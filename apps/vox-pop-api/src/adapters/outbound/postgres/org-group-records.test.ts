import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPgHarness } from './testing/harness.js';

/**
 * PGlite integration tests for Atmosphere Groups Phase 6 Milestone 2
 * (migration 0033): remote-post columns on `org_prompts`, `org_remote_replies`,
 * and `org_group_write_queue`.
 */

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());

const {
    recordOrgPrompt,
    setOrgPromptReplySpaceUri,
    getOrgPromptOwnership,
    listOrgPrompts,
    recordOrgRemoteReply,
    getOrgRemoteReply,
    getOrgRemoteRepliesByUris,
    listOrgRemoteRepliesByAuthor,
    deleteOrgRemoteReply,
    enqueueOrgGroupWrite,
    listOrgGroupWrites,
    markOrgGroupWriteAttempt,
    deleteOrgGroupWrite,
    countOrgGroupWrites,
} = await import('./org-content.js');

async function seedOrg(id: string): Promise<void> {
    await harness.db.query(
        `INSERT INTO organizations (id, name, slug, owner_id, created_at) VALUES ($1, $1, $1, 'owner-1', now())`,
        [id],
    );
}

beforeEach(async () => {
    await harness.reset();
    await seedOrg('org-grp');
    await seedOrg('org-hosted');
});
afterAll(() => harness.close());

describe('org_prompts remote-post fields (0033)', () => {
    it('stores and returns group metadata alongside hosted prompts cleanly', async () => {
        await recordOrgPrompt({
            orgId: 'org-grp',
            postId: 'p-remote',
            authorUid: 'u-recorder',
            groupDid: 'did:plc:grp1',
            remoteUri: 'at://did:plc:grp1/dev.antiphony.audio.post/p-remote',
            remoteCid: 'bafyp-remote',
        });
        await recordOrgPrompt({
            orgId: 'org-hosted',
            postId: 'p-hosted',
            authorUid: 'u-creator',
        });

        expect(await getOrgPromptOwnership('p-remote')).toEqual({
            orgId: 'org-grp',
            authorUid: 'u-recorder',
            groupDid: 'did:plc:grp1',
            remoteUri: 'at://did:plc:grp1/dev.antiphony.audio.post/p-remote',
            remoteCid: 'bafyp-remote',
        });
        expect(await getOrgPromptOwnership('p-hosted')).toEqual({
            orgId: 'org-hosted',
            authorUid: 'u-creator',
        });

        const spaceUri = 'at:space/did:plc:grp1/audio.voxpop.space.replies/p-remote';
        await setOrgPromptReplySpaceUri('p-remote', spaceUri);
        expect((await getOrgPromptOwnership('p-remote'))?.replySpaceUri).toBe(spaceUri);

        const page = await listOrgPrompts('org-grp', 10);
        expect(page.items).toHaveLength(1);
        expect(page.items[0]).toMatchObject({
            postId: 'p-remote',
            authorUid: 'u-recorder',
            groupDid: 'did:plc:grp1',
            remoteUri: 'at://did:plc:grp1/dev.antiphony.audio.post/p-remote',
            remoteCid: 'bafyp-remote',
            replySpaceUri: spaceUri,
        });
    });

    it('rejects duplicate remote_uri across prompts', async () => {
        await recordOrgPrompt({
            orgId: 'org-grp',
            postId: 'p1',
            authorUid: 'u-1',
            groupDid: 'did:plc:grp1',
            remoteUri: 'at://did:plc:grp1/dev.antiphony.audio.post/same',
            remoteCid: 'bafy1',
        });

        await expect(
            recordOrgPrompt({
                orgId: 'org-grp',
                postId: 'p2',
                authorUid: 'u-1',
                groupDid: 'did:plc:grp1',
                remoteUri: 'at://did:plc:grp1/dev.antiphony.audio.post/same',
                remoteCid: 'bafy2',
            }),
        ).rejects.toThrow();
    });
});

describe('org_remote_replies (0033)', () => {
    const spaceUri = 'at:space/did:plc:grp1/audio.voxpop.space.replies/p1';

    it('records, fetches by postId/URIs/author, and deletes remote reply attribution', async () => {
        await recordOrgRemoteReply({
            postId: 'r1',
            orgId: 'org-grp',
            promptPostId: 'p1',
            groupDid: 'did:plc:grp1',
            spaceUri,
            remoteUri: `${spaceUri}/did:plc:grp1/dev.antiphony.audio.post/r1`,
            remoteCid: 'bafyr1',
            authorUid: 'u-listener',
            authorDid: 'did:plc:listener',
        });

        const byId = await getOrgRemoteReply('r1');
        expect(byId).toMatchObject({
            postId: 'r1',
            orgId: 'org-grp',
            promptPostId: 'p1',
            authorUid: 'u-listener',
            authorDid: 'did:plc:listener',
        });

        const byUris = await getOrgRemoteRepliesByUris([`${spaceUri}/did:plc:grp1/dev.antiphony.audio.post/r1`]);
        expect(byUris.get(`${spaceUri}/did:plc:grp1/dev.antiphony.audio.post/r1`)?.authorUid).toBe('u-listener');

        const byAuthor = await listOrgRemoteRepliesByAuthor('u-listener');
        expect(byAuthor).toHaveLength(1);
        expect(byAuthor[0].postId).toBe('r1');

        await deleteOrgRemoteReply('r1');
        expect(await getOrgRemoteReply('r1')).toBeNull();
    });
});

describe('org_group_write_queue (0033)', () => {
    it('enqueues, orders oldest-first, tracks attempts, counts, and deletes queued writes', async () => {
        await enqueueOrgGroupWrite({
            id: 'q1',
            orgId: 'org-grp',
            promptPostId: 'p1',
            kind: 'reply',
            payload: { rkey: 'q1', text: 'first' },
        });
        await enqueueOrgGroupWrite({
            id: 'q2',
            orgId: 'org-grp',
            promptPostId: 'p1',
            kind: 'reply',
            payload: { rkey: 'q2', text: 'second' },
        });

        expect(await countOrgGroupWrites('org-grp')).toBe(2);
        const list = await listOrgGroupWrites('org-grp', 10);
        expect(list.map((w) => w.id)).toEqual(['q1', 'q2']);

        await markOrgGroupWriteAttempt('q1', 'Forbidden: role revoked');
        const afterAttempt = await listOrgGroupWrites('org-grp', 10);
        expect(afterAttempt[0].attempts).toBe(1);
        expect(afterAttempt[0].lastError).toBe('Forbidden: role revoked');

        await deleteOrgGroupWrite('q1');
        expect(await countOrgGroupWrites('org-grp')).toBe(1);
    });
});
