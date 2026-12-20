import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import { createPgHarness } from '../../outbound/postgres/testing/harness.js';
import { systemAuth } from '../../../testing/requests.js';

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());
vi.mock('../../../lib/auth/session-verifier.js', () =>
    import('../../../testing/session.js').then((m) => m.sessionVerifierModule()),
);

const { app } = await import('../../../app.js');
const {
    findOrCreateAuthUserByPhone,
    findOrCreateUnverifiedCallerByPhone,
} = await import('../../outbound/postgres/user-auth.js');
const { loadUserProfile } = await import('../../outbound/postgres/user-profile-read.js');

let sys: Record<string, string>;
beforeEach(async () => {
    await harness.reset();
    sys = systemAuth();
});
afterAll(() => harness.close());

describe('caller-ID verification & unverified callers', () => {
    it('keeps unverified caller separate from verified owner until confirmed', async () => {
        const verified = await findOrCreateAuthUserByPhone('+15551234567');
        const unverified = await findOrCreateUnverifiedCallerByPhone('+15551234567');

        expect(unverified.uid).not.toBe(verified.uid);
        expect((await loadUserProfile(unverified.uid))?.phoneVerified).toBe(false);
        expect((await loadUserProfile(verified.uid))?.phoneVerified).toBeUndefined();

        // Seed owner user and a reply rollup under the unverified caller.
        await harness.db.query(`INSERT INTO users (uid) VALUES ('owner-1')`);
        await harness.db.query(
            `INSERT INTO people (owner_uid, person_uid, total_replies, first_reply_at, last_reply_at)
             VALUES ('owner-1', $1, 2, now(), now())`,
            [unverified.uid],
        );

        // Start verification SMS flow.
        const startRes = await app().request('/api/v1/system/caller-verification/start', {
            method: 'POST',
            headers: { ...sys, 'content-type': 'application/json' },
            body: JSON.stringify({
                phoneNumber: '+15551234567',
                unverifiedUid: unverified.uid,
                promptPostId: 'p-1',
                creatorHandle: 'alice.bsky.social',
            }),
        });
        expect(startRes.status).toBe(200);
        const startJson = (await startRes.json()) as { data: { optedOut: boolean; token: string } };
        expect(startJson.data.optedOut).toBe(false);
        expect(startJson.data.token).toBeTruthy();

        // Confirm via token merges the unverified caller into the verified owner.
        const confirmRes = await app().request(
            `/api/v1/caller-verification/${startJson.data.token}/confirm`,
            { method: 'POST' },
        );
        expect(confirmRes.status).toBe(200);

        const mergedRows = await harness.db.query<{ person_uid: string; total_replies: number }>(
            `SELECT person_uid, total_replies FROM people WHERE owner_uid = 'owner-1'`,
        );
        expect(mergedRows.rows).toEqual([{ person_uid: verified.uid, total_replies: 2 }]);
    });

    it('promotes an unverified caller when no verified owner exists and caller replies YES', async () => {
        const unverified = await findOrCreateUnverifiedCallerByPhone('+15557654321');
        const startRes = await app().request('/api/v1/system/caller-verification/start', {
            method: 'POST',
            headers: { ...sys, 'content-type': 'application/json' },
            body: JSON.stringify({
                phoneNumber: '+15557654321',
                unverifiedUid: unverified.uid,
                promptPostId: 'p-1',
            }),
        });
        expect(startRes.status).toBe(200);

        const replyRes = await app().request('/api/v1/system/caller-verification/sms-reply', {
            method: 'POST',
            headers: { ...sys, 'content-type': 'application/json' },
            body: JSON.stringify({ phoneNumber: '+15557654321', body: 'yes' }),
        });
        expect(replyRes.status).toBe(200);
        expect((await replyRes.json() as { data: { action: string } }).data.action).toBe('verified');
        expect((await loadUserProfile(unverified.uid))?.phoneVerified).toBeUndefined();
    });

    it('honours STOP and START opt-out commands', async () => {
        const stopRes = await app().request('/api/v1/system/caller-verification/sms-reply', {
            method: 'POST',
            headers: { ...sys, 'content-type': 'application/json' },
            body: JSON.stringify({ phoneNumber: '+15559990000', body: 'STOP' }),
        });
        expect(stopRes.status).toBe(200);
        expect((await stopRes.json() as { data: { action: string } }).data.action).toBe('opted_out');

        const blocked = await app().request('/api/v1/system/caller-verification/start', {
            method: 'POST',
            headers: { ...sys, 'content-type': 'application/json' },
            body: JSON.stringify({
                phoneNumber: '+15559990000',
                unverifiedUid: 'u-1',
                promptPostId: 'p-1',
            }),
        });
        expect((await blocked.json() as { data: { optedOut: boolean } }).data.optedOut).toBe(true);

        const startOptIn = await app().request('/api/v1/system/caller-verification/sms-reply', {
            method: 'POST',
            headers: { ...sys, 'content-type': 'application/json' },
            body: JSON.stringify({ phoneNumber: '+15559990000', body: 'START' }),
        });
        expect((await startOptIn.json() as { data: { action: string } }).data.action).toBe('opted_in');
    });
});
