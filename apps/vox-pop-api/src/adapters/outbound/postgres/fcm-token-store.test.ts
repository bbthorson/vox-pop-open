import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPgHarness } from './testing/harness.js';

/**
 * `fcm_tokens` against a real Postgres — see `testing/harness.ts` for why these
 * are not mocked-SQL tests.
 *
 * What is worth testing here is not "does an INSERT insert". It is the two
 * properties `arrayUnion` / `arrayRemove` gave the Firestore version for free
 * and that the composite primary key has to reproduce: **registering twice is a
 * no-op, and removing something absent is not an error.** Both callers treat
 * these as fire-and-forget with no error path, so a port that started throwing
 * would surface as a failed notification registration and nothing else.
 */

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());

const { registerFcmToken, disableFcmToken, deleteAllFcmTokens, isFcmTokenRegistered, listFcmTokens } =
    await import('./fcm-token-store.js');

beforeEach(async () => {
    await harness.reset();
    // The cast of users this file addresses. `0005_wave4_foreign_keys.sql`
    // makes "the uid owning this row has a profile" a database fact, which
    // is what production has always guaranteed — the identity writer creates
    // the row before anything can be written on that uid's behalf.
    await harness.seedUsers('u-1', 'u-2');
});
afterAll(() => harness.close());

async function storedTokens(uid: string): Promise<string[]> {
    const { rows } = await harness.db.query<{ token: string }>(
        'SELECT token FROM fcm_tokens WHERE uid = $1 ORDER BY token',
        [uid],
    );
    return rows.map((r) => r.token);
}

describe('registerFcmToken', () => {
    it('registers a token', async () => {
        await registerFcmToken('u-1', 'tok-a');
        expect(await storedTokens('u-1')).toEqual(['tok-a']);
    });

    it('is idempotent — registering the same token twice leaves one row', async () => {
        await registerFcmToken('u-1', 'tok-a');
        await registerFcmToken('u-1', 'tok-a');
        expect(await storedTokens('u-1')).toEqual(['tok-a']);
    });

    it('keeps one row per device rather than one array per user', async () => {
        await registerFcmToken('u-1', 'tok-a');
        await registerFcmToken('u-1', 'tok-b');
        expect(await storedTokens('u-1')).toEqual(['tok-a', 'tok-b']);
    });

    /**
     * The primary key is `(uid, token)`, not `(token)`. Firestore never enforced
     * one-user-per-token and neither does this — a global unique constraint
     * would be a new invariant introduced by a port, which is how a migration
     * quietly starts rejecting writes that used to work.
     */
    it('lets two users hold the same token', async () => {
        await registerFcmToken('u-1', 'shared');
        await registerFcmToken('u-2', 'shared');
        expect(await storedTokens('u-1')).toEqual(['shared']);
        expect(await storedTokens('u-2')).toEqual(['shared']);
    });
});

describe('disableFcmToken', () => {
    it('removes only that token', async () => {
        await registerFcmToken('u-1', 'tok-a');
        await registerFcmToken('u-1', 'tok-b');

        await disableFcmToken('u-1', 'tok-a');

        expect(await storedTokens('u-1')).toEqual(['tok-b']);
    });

    it('does not throw for a token that was never registered', async () => {
        await expect(disableFcmToken('u-1', 'never-seen')).resolves.toBeUndefined();
    });

    it('does not reach into another user rows', async () => {
        await registerFcmToken('u-1', 'shared');
        await registerFcmToken('u-2', 'shared');

        await disableFcmToken('u-1', 'shared');

        expect(await storedTokens('u-2')).toEqual(['shared']);
    });
});

describe('isFcmTokenRegistered', () => {
    it('is false for an unknown token', async () => {
        expect(await isFcmTokenRegistered('u-1', 'tok-a')).toBe(false);
    });

    it('is true once registered and false once disabled', async () => {
        await registerFcmToken('u-1', 'tok-a');
        expect(await isFcmTokenRegistered('u-1', 'tok-a')).toBe(true);

        await disableFcmToken('u-1', 'tok-a');
        expect(await isFcmTokenRegistered('u-1', 'tok-a')).toBe(false);
    });

    /**
     * The `uid` predicate is what stops this answering "yes, somebody has that
     * token" — which drives the browser notification toggle and would be both
     * wrong and a small information leak.
     */
    it('is scoped to the user, not to the token alone', async () => {
        await registerFcmToken('u-2', 'shared');
        expect(await isFcmTokenRegistered('u-1', 'shared')).toBe(false);
    });
});

/**
 * The read `reply-notifications.ts` needed.
 *
 * It was fetching the Firestore `users/{uid}/private_data/fcm` document
 * directly, so on the Postgres path it saw none of the tokens
 * `registerFcmToken` had written here — and "no tokens" is a normal state that
 * logs at debug and returns, so push simply stopped with nothing to notice.
 */
describe('listFcmTokens', () => {
    it('returns every token for the user', async () => {
        await registerFcmToken('u-1', 'tok-a');
        await registerFcmToken('u-1', 'tok-b');

        expect((await listFcmTokens('u-1')).sort()).toEqual(['tok-a', 'tok-b']);
    });

    it('returns an empty array for a user with no tokens', async () => {
        expect(await listFcmTokens('nobody')).toEqual([]);
    });

    it('is scoped to the user — it does not return another user\'s tokens', async () => {
        await registerFcmToken('u-1', 'mine');
        await registerFcmToken('u-2', 'theirs');

        expect(await listFcmTokens('u-1')).toEqual(['mine']);
    });

    it('reflects a disabled token immediately', async () => {
        await registerFcmToken('u-1', 'tok-a');
        await registerFcmToken('u-1', 'tok-b');

        await disableFcmToken('u-1', 'tok-a');

        expect(await listFcmTokens('u-1')).toEqual(['tok-b']);
    });

    it('returns a stable order across calls', async () => {
        // Nothing depends on the order, but the caller indexes the multicast
        // response positionally to find stale tokens, so an unordered SELECT
        // would make that pairing harder to reason about than it needs to be.
        for (const t of ['t3', 't1', 't2']) await registerFcmToken('u-1', t);

        expect(await listFcmTokens('u-1')).toEqual(await listFcmTokens('u-1'));
    });
});

describe('deleteAllFcmTokens', () => {
    it('drops every token for the uid and none of anyone else', async () => {
        await registerFcmToken('u-1', 'phone');
        await registerFcmToken('u-1', 'laptop');
        await registerFcmToken('u-2', 'theirs');

        await deleteAllFcmTokens('u-1');

        expect(await listFcmTokens('u-1')).toEqual([]);
        expect(await listFcmTokens('u-2')).toEqual(['theirs']);
    });
});
