import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPgHarness } from './testing/harness.js';

/**
 * The user directory against a real Postgres.
 *
 * The property worth testing is the one Firebase Auth used to provide and a
 * partial unique index now does: **one phone number, one identity.** That is
 * what makes a voicemail and a web OTP sign-in from the same number resolve to
 * the same uid, and it is the difference between a stranger having a People row
 * and every stranger collapsing into one.
 */

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());

const auth = await import('./user-auth.js');

beforeEach(() => harness.reset());
afterAll(() => harness.close());

async function uidByPhone(phone: string): Promise<string | undefined> {
    const { rows } = await harness.db.query<{ uid: string }>(
        'SELECT uid FROM users WHERE phone_number = $1',
        [phone],
    );
    return rows[0]?.uid;
}

describe('newUid', () => {
    it('mints 28 alphanumerics, matching the shape already stored', async () => {
        expect(auth.newUid()).toMatch(/^[A-Za-z0-9]{28}$/);
    });

    /**
     * No separators, and the reason is a real bug rather than tidiness.
     * `person_enrichments` rebuilds its record `id` as `${viewer}_${target}` and
     * `targetUidFromId` splits on `_`; 0002 records the cross-viewer read a uid
     * containing an underscore would have caused. Minting one would re-arm it.
     */
    it('never mints a separator', async () => {
        for (let i = 0; i < 200; i++) expect(auth.newUid()).not.toMatch(/[^A-Za-z0-9]/);
    });

    it('does not repeat', async () => {
        const seen = new Set(Array.from({ length: 500 }, () => auth.newUid()));
        expect(seen.size).toBe(500);
    });
});

describe('findOrCreateAuthUserByPhone', () => {
    it('mints an identity for an unseen number, and says it did', async () => {
        const { uid, created } = await auth.findOrCreateAuthUserByPhone('+15551234567');
        expect(uid).toMatch(/^[A-Za-z0-9]{28}$/);
        expect(await uidByPhone('+15551234567')).toBe(uid);
        // `created` is the first-sight signal telephony gates its invite SMS
        // on. It has to come from here because this is the only place that
        // knows — the row is created by the statement that reports it.
        expect(created).toBe(true);
    });

    it('resolves a number it has seen to the same uid, and says it did not create it', async () => {
        // The whole point: leave a voicemail today, reply through the embed
        // tomorrow, land in one People row.
        const first = await auth.findOrCreateAuthUserByPhone('+15551234567');
        const second = await auth.findOrCreateAuthUserByPhone('+15551234567');
        expect(second.uid).toBe(first.uid);
        expect(second.created).toBe(false);

        const { rows } = await harness.db.query<{ n: number }>(
            'SELECT count(*)::int AS n FROM users WHERE phone_number = $1',
            ['+15551234567'],
        );
        expect(rows[0]!.n).toBe(1);
    });

    it('keeps two numbers apart', async () => {
        const a = await auth.findOrCreateAuthUserByPhone('+15550000001');
        const b = await auth.findOrCreateAuthUserByPhone('+15550000002');
        expect(a.uid).not.toBe(b.uid);
    });
});

describe('bindPhoneToAuthUser', () => {
    it('attaches a free number to the caller', async () => {
        await harness.seedUsers('u-1');
        expect(await auth.bindPhoneToAuthUser('u-1', '+15551234567')).toEqual({ ok: true });
        expect(await uidByPhone('+15551234567')).toBe('u-1');
    });

    it('is a no-op success when the caller already holds it', async () => {
        // A double-submit must not error.
        await harness.seedUsers('u-1');
        await auth.bindPhoneToAuthUser('u-1', '+15551234567');
        expect(await auth.bindPhoneToAuthUser('u-1', '+15551234567')).toEqual({ ok: true });
    });

    it('refuses rather than merges when the number is someone else s', async () => {
        // Merging two identities is a real operation with real consequences —
        // whose replies, whose voicemails, whose handle — and is not something
        // to do as a side effect of a settings form.
        await harness.seedUsers('u-1', 'u-2');
        await auth.bindPhoneToAuthUser('u-1', '+15551234567');

        expect(await auth.bindPhoneToAuthUser('u-2', '+15551234567')).toEqual({
            ok: false,
            reason: 'in-use',
        });
        expect(await uidByPhone('+15551234567')).toBe('u-1');
    });

    it('throws for a uid with no record', async () => {
        await expect(auth.bindPhoneToAuthUser('ghost', '+15551234567')).rejects.toThrow();
    });
});

describe('ensureAuthUser', () => {
    it('creates a caller-named identity and reports it', async () => {
        expect(await auth.ensureAuthUser('dev-test-user-001', { displayName: 'Dev' })).toBe(true);
        expect(await auth.ensureAuthUser('dev-test-user-001')).toBe(false);
    });
});

describe('revokeUserSessions', () => {
    /**
     * Not a port — a fix. The Firebase version called Firebase Auth's
     * `revokeRefreshTokens`, which invalidates Firebase ID tokens and session
     * cookies. This service has issued neither since the credential collapse, so
     * the call has been a no-op and `deactivateUser` has been deactivating
     * accounts without ending their sessions.
     */
    it('deletes every refresh family the uid holds', async () => {
        await harness.seedUsers('u-1', 'u-2');
        for (const [hash, uid, family] of [
            ['h1', 'u-1', 'f1'],
            ['h2', 'u-1', 'f2'],
            ['h3', 'u-2', 'f3'],
        ]) {
            await harness.db.query(
                `INSERT INTO refresh_tokens
                     (token_hash, uid, family_id, audience, ttl_seconds, expires_at)
                 VALUES ($1, $2, $3, 'creator', 300, now() + interval '1 day')`,
                [hash, uid, family],
            );
        }

        await auth.revokeUserSessions('u-1');

        const { rows } = await harness.db.query<{ uid: string }>('SELECT uid FROM refresh_tokens');
        expect(rows.map((r) => r.uid)).toEqual(['u-2']);
    });
});

describe('deleteAuthUser', () => {
    it('cascades to everything keyed on the uid', async () => {
        await harness.seedUsers('u-1');
        await harness.db.query(`INSERT INTO fcm_tokens (uid, token) VALUES ('u-1', 'tok')`);
        await harness.db.query(
            `INSERT INTO refresh_tokens (token_hash, uid, family_id, audience, ttl_seconds, expires_at)
             VALUES ('h', 'u-1', 'f', 'creator', 300, now() + interval '1 day')`,
        );

        await auth.deleteAuthUser('u-1');

        for (const table of ['users', 'fcm_tokens', 'refresh_tokens']) {
            const { rows } = await harness.db.query<{ n: number }>(
                `SELECT count(*)::int AS n FROM ${table}`,
            );
            expect(rows[0]!.n, table).toBe(0);
        }
    });

    it('does NOT reach the handle — which is why purgeOrphanedUser exists', async () => {
        // `handles` carries no foreign key, because a row there can be an org
        // reservation under the `'system'` sentinel. The signin rollback calls
        // both functions for exactly this reason.
        await harness.seedUsers('u-1');
        await harness.db.query(`INSERT INTO handles (handle, uid) VALUES ('brad', 'u-1')`);

        await auth.deleteAuthUser('u-1');

        const { rows } = await harness.db.query<{ n: number }>(
            'SELECT count(*)::int AS n FROM handles',
        );
        expect(rows[0]!.n).toBe(1);
    });
});
