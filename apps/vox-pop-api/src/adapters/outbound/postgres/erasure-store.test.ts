import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPgHarness } from './testing/harness.js';

/**
 * The Postgres half of erasure, against the real migrations. What matters:
 * every row tied to an erased post or user goes, nothing belonging to anyone
 * else does, and running any of it twice is harmless.
 */

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());

const { deletePostAppState, detachKeptReplies, forgetReplyCounters, deleteUserRows, readErasureSubject } =
    await import('./erasure-store.js');

const q = async (text: string, params: unknown[] = []) => (await harness.db.query(text, params)).rows;
const count = async (table: string) =>
    (await harness.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)).rows[0]?.n;

beforeEach(async () => {
    await harness.reset();
    await harness.seedUsers('erased', 'other', 'listener');
});
afterAll(() => harness.close());

describe('deletePostAppState', () => {
    beforeEach(async () => {
        await q(`INSERT INTO prompt_app_state (post_id, reply_count) VALUES ('p1', 2), ('p-other', 1)`);
        await q(`INSERT INTO reply_enrichments (post_id, root_post_id, notes) VALUES
            ('r1', 'p1', 'n'), ('r-kept', 'p1', 'n'), ('r-other', 'p-other', 'n')`);
        await q(`INSERT INTO voicemail_extensions (uid, extension, post_id) VALUES ('erased', '1', 'p1')`);
        await q(`INSERT INTO user_app_state (uid, default_prompt_id) VALUES ('erased', 'p1'), ('other', 'p-other')`);
        await q(`INSERT INTO pending_uploads (id, storage_path, mime_type, size_bytes, parent_post_id, ip_hash, expires_at)
            VALUES ('u1', 's', 'audio/webm', 1, 'p1', 'h', now() + interval '1 hour')`);
    });

    it("removes a prompt's state and every reply enrichment grouped under it, and nothing else", async () => {
        await deletePostAppState(['p1']);

        expect(await q('SELECT post_id FROM prompt_app_state')).toEqual([{ post_id: 'p-other' }]);
        expect(await q('SELECT post_id FROM reply_enrichments')).toEqual([{ post_id: 'r-other' }]);
        expect(await count('voicemail_extensions')).toBe(0);
        expect(await count('pending_uploads')).toBe(0);
        expect(await q('SELECT uid, default_prompt_id FROM user_app_state ORDER BY uid')).toEqual([
            { uid: 'erased', default_prompt_id: null },
            { uid: 'other', default_prompt_id: 'p-other' },
        ]);
    });

    it('is idempotent and accepts an empty list', async () => {
        await deletePostAppState(['p1']);
        await deletePostAppState(['p1', 'p1']);
        await deletePostAppState([]);
        expect(await count('reply_enrichments')).toBe(1);
    });
});

describe('detachKeptReplies', () => {
    it("drops the erased creator's enrichment of a kept reply", async () => {
        await q(`INSERT INTO reply_enrichments (post_id, root_post_id, notes) VALUES ('r-kept', 'p1', 'n'), ('r2', 'p2', 'n')`);
        await detachKeptReplies(['r-kept']);
        expect(await q('SELECT post_id FROM reply_enrichments')).toEqual([{ post_id: 'r2' }]);
    });
});

describe('forgetReplyCounters', () => {
    it("decrements the prompt's count and the replier's People row, removing the row at zero", async () => {
        await q(`INSERT INTO prompt_app_state (post_id, reply_count) VALUES ('p1', 1)`);
        await q(`INSERT INTO people (owner_uid, person_uid, total_replies, first_reply_at, last_reply_at)
            VALUES ('other', 'listener', 2, now(), now())`);

        await forgetReplyCounters({ rootPostId: 'p1', ownerUid: 'other', replierUid: 'listener' });
        expect(await q('SELECT reply_count FROM prompt_app_state')).toEqual([{ reply_count: 0 }]);
        expect(await q('SELECT total_replies FROM people')).toEqual([{ total_replies: 1 }]);

        await forgetReplyCounters({ rootPostId: 'p1', ownerUid: 'other', replierUid: 'listener' });
        expect(await q('SELECT reply_count FROM prompt_app_state')).toEqual([{ reply_count: 0 }]);
        expect(await count('people')).toBe(0);
    });
});

describe('deleteUserRows', () => {
    beforeEach(async () => {
        await q(`UPDATE users SET bluesky_did = 'did:plc:erased' WHERE uid = 'erased'`);
        await q(`INSERT INTO people (owner_uid, person_uid, total_replies, first_reply_at, last_reply_at) VALUES
            ('erased', 'listener', 1, now(), now()),
            ('other', 'erased', 1, now(), now()),
            ('other', 'listener', 1, now(), now())`);
        await q(`INSERT INTO person_enrichments (viewer_uid, target_uid, notes) VALUES
            ('erased', 'listener', 'a'), ('other', 'erased', 'b'), ('other', 'listener', 'c')`);
        await q(`INSERT INTO handles (handle, uid) VALUES ('erased-handle', 'erased'), ('other-handle', 'other')`);
        await q(`INSERT INTO organizations (id, name, slug, owner_id, created_at) VALUES ('o1', 'Erased Co', 'erased-co', 'erased', now())`);
        await q(`INSERT INTO organization_members (org_id, uid, role, joined_at) VALUES ('o1', 'other', 'member', now())`);
        await q(`INSERT INTO push_tokens (uid, kind, token) VALUES ('erased', 'expo', 't1'), ('other', 'expo', 't2')`);
        await q(`INSERT INTO connector_configs (owner_id, connector_type, created_at, updated_at) VALUES ('erased', 'telephony', now(), now())`);
        await q(`INSERT INTO screening_rules (id, owner_id, e164, action, source, created_at) VALUES ('s1', 'erased', '+15550000000', 'allow', 'manual', now())`);
        await q(`INSERT INTO atproto_oauth_sessions (key, ciphertext) VALUES ('did:plc:erased', 'x'), ('did:plc:other', 'y')`);
        await q(`INSERT INTO idempotency_keys (uid, key_hash, status, expires_at) VALUES ('erased', 'k', 'done', now() + interval '1 day')`);
    });

    it('removes every row keyed to the user, on either side of a CRM, and leaves everyone else', async () => {
        const subject = await readErasureSubject('erased');
        expect(subject).toEqual({ did: 'did:plc:erased' });

        const counts = await deleteUserRows('erased', subject!.did);

        expect(counts).toMatchObject({ users: 1, 'people.as_contact': 1, 'person_enrichments.as_contact': 1, handles: 1, organizations: 1 });
        expect(await q('SELECT uid FROM users ORDER BY uid')).toEqual([{ uid: 'listener' }, { uid: 'other' }]);
        expect(await q('SELECT owner_uid, person_uid FROM people')).toEqual([{ owner_uid: 'other', person_uid: 'listener' }]);
        expect(await q('SELECT viewer_uid, target_uid FROM person_enrichments')).toEqual([
            { viewer_uid: 'other', target_uid: 'listener' },
        ]);
        expect(await q('SELECT handle FROM handles')).toEqual([{ handle: 'other-handle' }]);
        expect(await count('organizations')).toBe(0);
        expect(await count('organization_members')).toBe(0);
        expect(await q('SELECT uid FROM push_tokens')).toEqual([{ uid: 'other' }]);
        expect(await count('connector_configs')).toBe(0);
        expect(await count('screening_rules')).toBe(0);
        expect(await q('SELECT key FROM atproto_oauth_sessions')).toEqual([{ key: 'did:plc:other' }]);
        expect(await count('idempotency_keys')).toBe(0);
    });

    it('is idempotent: a second run finds nothing and the subject is gone', async () => {
        await deleteUserRows('erased', 'did:plc:erased');
        expect(await readErasureSubject('erased')).toBeNull();
        const again = await deleteUserRows('erased', null);
        expect(Object.values(again).every((n) => n === 0)).toBe(true);
    });
});
