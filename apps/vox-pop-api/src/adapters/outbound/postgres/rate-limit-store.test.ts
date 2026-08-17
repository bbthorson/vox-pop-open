import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPgHarness } from './testing/harness.js';

/**
 * The Postgres `RateLimitStore` binding.
 *
 * No shared contract file for this port yet — it was created in Phase 4 with
 * two implementations that are already covered from opposite ends (the
 * Firestore one through `middleware/rate-limit.test.ts`, which predates the
 * seam). Writing one is worthwhile when the Durable Object arrives at Phase D
 * and there are three; the expectations below are what it would say.
 *
 * What matters here is the arithmetic at the boundary and the window edge,
 * because both are off-by-one shaped and neither is visible from a route: a
 * limiter that allows `limit + 1` looks like a working limiter.
 */

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());

const { postgresRateLimitStore: store, deleteExpiredRateLimits } = await import(
    './rate-limit-store.js'
);

const WINDOW = 60_000;

afterAll(() => harness.close());

describe('hit', () => {
    beforeEach(() => harness.reset());

    it('allows exactly `limit` requests, then refuses', async () => {
        const results: boolean[] = [];
        for (let i = 0; i < 5; i++) results.push(await store.hit('k', 3, WINDOW));

        expect(results).toEqual([true, true, true, false, false]);
    });

    it('counts each key independently', async () => {
        expect(await store.hit('a', 1, WINDOW)).toBe(true);
        expect(await store.hit('a', 1, WINDOW)).toBe(false);
        // A different bucket, or a different client — the key is opaque here
        // and composed by the caller, which is what keeps presets apart.
        expect(await store.hit('b', 1, WINDOW)).toBe(true);
    });

    it('counts concurrent hits exactly once each', async () => {
        // The property the whole port exists for. A read-then-write would let
        // several callers see the same count and all pass.
        const outcomes = await Promise.all(
            Array.from({ length: 10 }, () => store.hit('k', 4, WINDOW)),
        );
        expect(outcomes.filter(Boolean)).toHaveLength(4);
    });

    it('restarts the window in place once it closes', async () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(new Date('2026-08-17T12:00:00.000Z'));
            expect(await store.hit('k', 1, WINDOW)).toBe(true);
            expect(await store.hit('k', 1, WINDOW)).toBe(false);

            vi.advanceTimersByTime(WINDOW + 1);

            // Reused, not collected — a lapsed window is still a live row, which
            // is why the sweep keys on `expires_at` and not on `reset_at`.
            expect(await store.hit('k', 1, WINDOW)).toBe(true);
            const { rows } = await harness.db.query<{ n: number }>(
                'SELECT count(*)::int AS n FROM rate_limits',
            );
            expect(rows[0]!.n).toBe(1);
        } finally {
            vi.useRealTimers();
        }
    });

    it('still refuses one millisecond before the window closes', async () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(new Date('2026-08-17T12:00:00.000Z'));
            await store.hit('k', 1, WINDOW);

            vi.advanceTimersByTime(WINDOW - 1);

            expect(await store.hit('k', 1, WINDOW)).toBe(false);
        } finally {
            vi.useRealTimers();
        }
    });

    /**
     * The Firestore binding capped `count` at the limit because it skipped the
     * write once blocked — a billable-write optimisation, not a rule. Here the
     * row is written regardless, so the counter keeps climbing. Pinned because
     * it is a deliberate divergence, and because how hard a blocked client is
     * still pushing is worth being able to see.
     */
    it('keeps counting past the limit', async () => {
        for (let i = 0; i < 5; i++) await store.hit('k', 2, WINDOW);

        const { rows } = await harness.db.query<{ count: number }>(
            'SELECT count FROM rate_limits WHERE key = $1',
            ['k'],
        );
        expect(rows[0]!.count).toBe(5);
    });

    it('sets expires_at an hour past the window, as a buffer for in-flight requests', async () => {
        await store.hit('k', 1, WINDOW);

        const { rows } = await harness.db.query<{ reset_at: Date; expires_at: Date }>(
            'SELECT reset_at, expires_at FROM rate_limits WHERE key = $1',
            ['k'],
        );
        const gap = rows[0]!.expires_at.getTime() - rows[0]!.reset_at.getTime();
        expect(gap).toBe(60 * 60 * 1000);
    });
});

describe('deleteExpiredRateLimits', () => {
    beforeEach(() => harness.reset());

    it('collects on expires_at, never on a merely-closed window', async () => {
        // A closed window is reusable. Collecting it would delete a live row
        // and force the next request to insert a new one for no benefit.
        await harness.db.query(
            `INSERT INTO rate_limits (key, count, reset_at, expires_at) VALUES
                 ('collectable', 9, now() - interval '2 hours', now() - interval '1 hour'),
                 ('closed-but-live', 9, now() - interval '1 minute', now() + interval '59 minutes')`,
        );

        expect(await deleteExpiredRateLimits()).toBe(1);

        const { rows } = await harness.db.query<{ key: string }>('SELECT key FROM rate_limits');
        expect(rows.map((r) => r.key)).toEqual(['closed-but-live']);
    });
});
