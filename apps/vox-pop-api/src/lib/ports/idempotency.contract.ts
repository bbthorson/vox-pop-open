import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { IdempotencyKey, IdempotencyPolicy, IdempotencyStore } from './idempotency.js';

/**
 * Executable form of the contract in `idempotency.ts`.
 *
 * Not a test file (no `.test.ts`, so vitest won't collect it) — a suite any
 * implementation runs against itself. The Firestore binding does, in
 * `adapters/outbound/firebase/idempotency-store.test.ts`; the Postgres or
 * Durable-Object binding Phase C picks (`specs/future/cloudflare-migration.md`
 * § 5) adds one line and inherits every expectation below.
 *
 * Two things are pinned here that a reimplementation would otherwise be free to
 * get subtly wrong:
 *
 *   - **Both clocks.** The 24h TTL and the 15m processing timeout are measured
 *     from the *claim*, and a completed record stops replaying once the TTL is
 *     up. Time is moved with fake timers rather than waited out.
 *   - **Atomicity.** Concurrent claims on one key produce exactly one winner.
 *     `INSERT … ON CONFLICT` gets this right, a read-then-write does not, and
 *     the difference only ever shows up as a double charge in production.
 */

/** The real policy — same numbers `lib/idempotency.ts` uses. */
export const CONTRACT_POLICY: IdempotencyPolicy = {
    ttlMs: 24 * 60 * 60 * 1000,
    processingTimeoutMs: 15 * 60 * 1000,
};

const KEY: IdempotencyKey = { uid: 'user-a', keyHash: 'a'.repeat(64) };
/** Same raw key, different caller — the M5 cross-user isolation case. */
const OTHER_USER: IdempotencyKey = { uid: 'user-b', keyHash: KEY.keyHash };
/** Same caller, different key. */
const OTHER_KEY: IdempotencyKey = { uid: 'user-a', keyHash: 'b'.repeat(64) };

/**
 * @param makeStore Must hand back an **empty** store on every call.
 */
export function describeIdempotencyStoreContract(
    name: string,
    makeStore: () => IdempotencyStore | Promise<IdempotencyStore>,
): void {
    describe(`IdempotencyStore contract — ${name}`, () => {
        beforeEach(() => {
            // Fixed epoch so `advanceTimersByTime` moves `Date.now()` and any
            // server-side timestamp the implementation stamps in lockstep.
            vi.useFakeTimers();
            vi.setSystemTime(new Date('2026-08-15T12:00:00.000Z'));
        });

        afterEach(() => {
            vi.useRealTimers();
        });

        it('claims a key nobody has seen', async () => {
            const store = await makeStore();

            expect(await store.claim(KEY, CONTRACT_POLICY)).toEqual({ outcome: 'claimed' });
        });

        it('refuses a second claim while the first is still in flight', async () => {
            const store = await makeStore();
            await store.claim(KEY, CONTRACT_POLICY);

            expect(await store.claim(KEY, CONTRACT_POLICY)).toEqual({ outcome: 'in-progress' });
        });

        it('produces exactly one winner among concurrent claims', async () => {
            const store = await makeStore();

            const outcomes = (
                await Promise.all([
                    store.claim(KEY, CONTRACT_POLICY),
                    store.claim(KEY, CONTRACT_POLICY),
                    store.claim(KEY, CONTRACT_POLICY),
                ])
            ).map((c) => c.outcome);

            expect(outcomes.filter((o) => o === 'claimed')).toHaveLength(1);
            expect(outcomes.filter((o) => o === 'in-progress')).toHaveLength(2);
        });

        it('replays the stored response once the attempt completes', async () => {
            const store = await makeStore();
            await store.claim(KEY, CONTRACT_POLICY);
            const envelope = { success: true, data: { postId: 'p-1', nested: [1, 'two', null] } };

            await store.complete(KEY, envelope, CONTRACT_POLICY);

            expect(await store.claim(KEY, CONTRACT_POLICY)).toEqual({
                outcome: 'replay',
                response: envelope,
            });
        });

        it('lets the next attempt claim freshly after a release', async () => {
            const store = await makeStore();
            await store.claim(KEY, CONTRACT_POLICY);

            await store.release(KEY);

            expect(await store.claim(KEY, CONTRACT_POLICY)).toEqual({ outcome: 'claimed' });
        });

        it('treats releasing a key it never held as a no-op', async () => {
            const store = await makeStore();

            await expect(store.release(KEY)).resolves.toBeUndefined();
        });

        it('still refuses one second before the processing timeout', async () => {
            const store = await makeStore();
            await store.claim(KEY, CONTRACT_POLICY);

            vi.advanceTimersByTime(CONTRACT_POLICY.processingTimeoutMs - 1000);

            expect(await store.claim(KEY, CONTRACT_POLICY)).toEqual({ outcome: 'in-progress' });
        });

        it('takes over a claim abandoned past the processing timeout', async () => {
            const store = await makeStore();
            await store.claim(KEY, CONTRACT_POLICY);

            // The crash case `release` cannot cover: the holder died between
            // claiming and finishing. Without takeover every retry 409s for the
            // rest of the 24h TTL.
            vi.advanceTimersByTime(CONTRACT_POLICY.processingTimeoutMs + 1000);

            expect(await store.claim(KEY, CONTRACT_POLICY)).toEqual({ outcome: 'claimed' });
            // ...and the takeover restarts the timeout, so a retry right behind
            // it is refused rather than also being handed the key.
            expect(await store.claim(KEY, CONTRACT_POLICY)).toEqual({ outcome: 'in-progress' });
        });

        it('still replays one second before the TTL is up', async () => {
            const store = await makeStore();
            await store.claim(KEY, CONTRACT_POLICY);
            await store.complete(KEY, { success: true }, CONTRACT_POLICY);

            vi.advanceTimersByTime(CONTRACT_POLICY.ttlMs - 1000);

            expect(await store.claim(KEY, CONTRACT_POLICY)).toEqual({
                outcome: 'replay',
                response: { success: true },
            });
        });

        it('forgets a completed record once the TTL has lapsed', async () => {
            const store = await makeStore();
            await store.claim(KEY, CONTRACT_POLICY);
            await store.complete(KEY, { success: true }, CONTRACT_POLICY);

            // Measured from the claim, not from the completion — see
            // `IdempotencyStore.complete`. Past it the key is as good as unseen.
            vi.advanceTimersByTime(CONTRACT_POLICY.ttlMs + 1000);

            expect(await store.claim(KEY, CONTRACT_POLICY)).toEqual({ outcome: 'claimed' });
        });

        it('keeps two callers presenting the same key value apart (M5)', async () => {
            const store = await makeStore();
            await store.claim(KEY, CONTRACT_POLICY);
            await store.complete(KEY, { success: true, data: { secret: 'user-a only' } }, CONTRACT_POLICY);

            // User B must neither see A's response nor be blocked by A's claim.
            expect(await store.claim(OTHER_USER, CONTRACT_POLICY)).toEqual({ outcome: 'claimed' });
        });

        it('keeps two keys from one caller apart', async () => {
            const store = await makeStore();
            await store.claim(KEY, CONTRACT_POLICY);

            expect(await store.claim(OTHER_KEY, CONTRACT_POLICY)).toEqual({ outcome: 'claimed' });
        });

        it('scopes a release to its own key', async () => {
            const store = await makeStore();
            await store.claim(KEY, CONTRACT_POLICY);
            await store.claim(OTHER_KEY, CONTRACT_POLICY);

            await store.release(OTHER_KEY);

            expect(await store.claim(KEY, CONTRACT_POLICY)).toEqual({ outcome: 'in-progress' });
        });
    });
}
