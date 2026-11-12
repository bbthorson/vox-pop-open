import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TenantStatsSchema } from 'shared/types/stats';

/**
 * The tenant-stats cache. The XRPC caller is mocked at its module so these
 * tests count upstream calls directly; the caller itself is covered in
 * `antiphony-xrpc.test.ts`. Time is moved with a `Date.now` spy, which the
 * presets restore before each test.
 */

vi.mock('./antiphony-xrpc.js', async (orig) => ({
    ...(await orig<typeof import('./antiphony-xrpc.js')>()),
    callAntiphonyXrpc: vi.fn(),
}));

const { callAntiphonyXrpc } = await import('./antiphony-xrpc.js');
const { getTenantStats, resetTenantStatsCacheForTests, TenantStatsUnavailableError, TENANT_STATS_TTL_MS } =
    await import('./tenant-stats.js');

const counts = (n: number) => ({ posts: n, prompts: n, replies: 0 });
const statsWith = (n: number) =>
    TenantStatsSchema.parse({
        posts: { totals: counts(n), windows: { last24h: counts(0), last7d: counts(0) } },
        remotePosts: { totals: counts(0), windows: { last24h: counts(0), last7d: counts(0) } },
        asOf: '2026-11-11T00:00:00.000Z',
    });

const T0 = 1_800_000_000_000;

beforeEach(() => {
    vi.resetAllMocks();
    resetTenantStatsCacheForTests();
    vi.spyOn(Date, 'now').mockReturnValue(T0);
});

describe('getTenantStats', () => {
    it('asks for getStats over XRPC with the upstream schema', async () => {
        vi.mocked(callAntiphonyXrpc).mockResolvedValue({ ok: true, status: 200, data: statsWith(1) });

        await getTenantStats(null);

        expect(callAntiphonyXrpc).toHaveBeenCalledWith(
            null,
            { type: 'query', nsid: 'dev.antiphony.tenant.getStats' },
            TenantStatsSchema,
        );
    });

    it('serves a copy younger than the TTL without calling upstream again', async () => {
        vi.mocked(callAntiphonyXrpc).mockResolvedValue({ ok: true, status: 200, data: statsWith(1) });

        await getTenantStats(null);
        vi.spyOn(Date, 'now').mockReturnValue(T0 + TENANT_STATS_TTL_MS - 1);
        const second = await getTenantStats(null);

        expect(second.posts.totals.posts).toBe(1);
        expect(callAntiphonyXrpc).toHaveBeenCalledTimes(1);
    });

    it('refetches once the copy is TTL old', async () => {
        vi.mocked(callAntiphonyXrpc)
            .mockResolvedValueOnce({ ok: true, status: 200, data: statsWith(1) })
            .mockResolvedValueOnce({ ok: true, status: 200, data: statsWith(2) });

        await getTenantStats(null);
        vi.spyOn(Date, 'now').mockReturnValue(T0 + TENANT_STATS_TTL_MS);
        const second = await getTenantStats(null);

        expect(second.posts.totals.posts).toBe(2);
        expect(callAntiphonyXrpc).toHaveBeenCalledTimes(2);
    });

    it('shares one upstream call between concurrent loads', async () => {
        vi.mocked(callAntiphonyXrpc).mockResolvedValue({ ok: true, status: 200, data: statsWith(1) });

        await Promise.all([getTenantStats(null), getTenantStats(null), getTenantStats(null)]);

        expect(callAntiphonyXrpc).toHaveBeenCalledTimes(1);
    });

    it('throws on a failed fetch and does not cache it, so the next load retries', async () => {
        vi.mocked(callAntiphonyXrpc)
            .mockResolvedValueOnce({ ok: false, kind: 'xrpc', status: 429, error: 'RateLimitExceeded', message: 'slow down' })
            .mockResolvedValueOnce({ ok: true, status: 200, data: statsWith(3) });

        await expect(getTenantStats(null)).rejects.toBeInstanceOf(TenantStatsUnavailableError);
        // Same instant: a cached failure would answer here without a call.
        const retried = await getTenantStats(null);

        expect(retried.posts.totals.posts).toBe(3);
        expect(callAntiphonyXrpc).toHaveBeenCalledTimes(2);
    });

    it('does not serve an expired copy when the refetch fails', async () => {
        vi.mocked(callAntiphonyXrpc)
            .mockResolvedValueOnce({ ok: true, status: 200, data: statsWith(1) })
            .mockResolvedValueOnce({ ok: false, kind: 'transport', status: 502, message: 'down', timedOut: true });

        await getTenantStats(null);
        vi.spyOn(Date, 'now').mockReturnValue(T0 + TENANT_STATS_TTL_MS);

        await expect(getTenantStats(null)).rejects.toThrow('getStats timed out');
    });
});
