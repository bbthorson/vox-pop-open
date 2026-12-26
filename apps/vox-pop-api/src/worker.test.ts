import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * The Worker's `scheduled` handler.
 *
 * ## The bug this suite exists for
 *
 * `runTtlSweep` had **no caller**. On Cloud Run it was driven by a Cloud
 * Scheduler job POSTing `/api/v1/system/ttl/sweep`; no scheduler survived the
 * move to Workers, `wrangler.jsonc` carried one cron line, and `scheduled()`
 * took no argument and ran the enrichment sweep unconditionally. So from Phase
 * D until the launch audit nothing collected expired rows, and `rate_limits`,
 * `refresh_tokens`, `idempotency_keys` and `pending_uploads` grew without
 * bound.
 *
 * It could not have been caught from behaviour. Every read in those adapters
 * re-checks the clock, so an uncollected row is never *used* — the property
 * that makes the sweep safe to be late is the one that makes it invisible when
 * it never runs. Which is exactly why it needs a test that asserts the wiring
 * rather than the outcome.
 */

vi.mock('./lib/enrichment-sweep.js', () => ({ runEnrichmentSweep: vi.fn(), SWEEP_BATCH_SIZE: 100 }));
vi.mock('./lib/ttl-sweep.js', () => ({ runTtlSweep: vi.fn() }));
vi.mock('./lib/push-receipt-sweep.js', () => ({ runPushReceiptSweep: vi.fn() }));
vi.mock('./lib/atmosphere-groups/queue.js', () => ({ drainAllOrgGroupWriteQueues: vi.fn() }));
vi.mock('./app.js', () => ({ app: () => ({ fetch: vi.fn() }) }));

const { runEnrichmentSweep } = await import('./lib/enrichment-sweep.js');
const { runTtlSweep } = await import('./lib/ttl-sweep.js');
const { runPushReceiptSweep } = await import('./lib/push-receipt-sweep.js');
const { drainAllOrgGroupWriteQueues } = await import('./lib/atmosphere-groups/queue.js');
const { ENRICHMENT_PENDING_KEY, markEnrichmentPending, resetEnrichmentPendingFlagForTest } = await import(
    './lib/enrichment-pending-flag.js'
);
const worker = (await import('./worker.js')).default;

/** An in-memory stand-in for the KV binding. */
function fakeKv(initial: Record<string, string> = {}) {
    const data = new Map(Object.entries(initial));
    return {
        data,
        get: vi.fn(async (key: string) => data.get(key) ?? null),
        put: vi.fn(async (key: string, value: string) => void data.set(key, value)),
        delete: vi.fn(async (key: string) => void data.delete(key)),
    };
}

const ENRICHMENT_CRON = '*/30 * * * *';
const TTL_CRON = '7 * * * *';

const enrichmentResult: Awaited<ReturnType<typeof runEnrichmentSweep>> = {
    examined: 0,
    scored: 0,
    alreadyComplete: 0,
    stillPending: 0,
    unavailable: 0,
    errors: 0,
    notConfigured: 0,
    gated: 0,
    durationMs: 0,
};
const ttlResult: Awaited<ReturnType<typeof runTtlSweep>> = {
    refreshTokens: 0,
    oauthStates: 0,
    handoffCodes: 0,
    responderHandoffs: 0,
    rateLimits: 0,
    pendingUploads: 0,
    stagedObjects: 0,
    privatePrompts: 0,
    idempotencyKeys: 0,
    failed: [],
    durationMs: 0,
};

beforeEach(() => {
    resetEnrichmentPendingFlagForTest();
    vi.mocked(runEnrichmentSweep).mockReset().mockResolvedValue(enrichmentResult);
    vi.mocked(runTtlSweep).mockReset().mockResolvedValue(ttlResult);
    vi.mocked(runPushReceiptSweep).mockReset().mockResolvedValue({ checked: 0, pruned: 0, expired: 0 });
    vi.mocked(drainAllOrgGroupWriteQueues).mockReset().mockResolvedValue({ orgs: 0, drained: 0, failed: 0 });
});

describe('scheduled', () => {
    it('runs the TTL, push receipt, group queue and enrichment sweeps on the hourly cron', async () => {
        await worker.scheduled({ cron: TTL_CRON });

        expect(runTtlSweep).toHaveBeenCalledTimes(1);
        expect(runPushReceiptSweep).toHaveBeenCalledTimes(1);
        expect(drainAllOrgGroupWriteQueues).toHaveBeenCalledTimes(1);
        expect(runEnrichmentSweep).toHaveBeenCalledTimes(1);
    });

    it('still checks push receipts when the TTL sweep fails', async () => {
        vi.mocked(runTtlSweep).mockRejectedValue(new Error('neon down'));

        await worker.scheduled({ cron: TTL_CRON });

        expect(runPushReceiptSweep).toHaveBeenCalledTimes(1);
    });

    it('still drains the group queues when the sweeps before it fail', async () => {
        vi.mocked(runTtlSweep).mockRejectedValue(new Error('neon down'));
        vi.mocked(runPushReceiptSweep).mockRejectedValue(new Error('expo down'));

        await worker.scheduled({ cron: TTL_CRON });

        expect(drainAllOrgGroupWriteQueues).toHaveBeenCalledTimes(1);
    });

    it('runs the enrichment sweep on its own cron, and nothing else', async () => {
        await worker.scheduled({ cron: ENRICHMENT_CRON });

        expect(runEnrichmentSweep).toHaveBeenCalledTimes(1);
        expect(runTtlSweep).not.toHaveBeenCalled();
        expect(runPushReceiptSweep).not.toHaveBeenCalled();
    });

    it('falls back to the enrichment sweep on an unrecognised cron', async () => {
        // A schedule edited in `wrangler.jsonc` without touching the constants
        // in `worker.ts` should degrade to "runs the important one twice", not
        // to "runs nothing" — enrichment is the sweep whose absence users feel.
        await worker.scheduled({ cron: '0 0 * * *' });

        expect(runEnrichmentSweep).toHaveBeenCalledTimes(1);
        expect(runTtlSweep).not.toHaveBeenCalled();
    });

    it('does not throw when a sweep fails', async () => {
        // An uncaught throw here is recorded by Cloudflare and says nothing
        // about which pass failed or how far it got.
        vi.mocked(runTtlSweep).mockRejectedValue(new Error('neon down'));

        await expect(worker.scheduled({ cron: TTL_CRON })).resolves.toBeUndefined();
    });

    it('awaits the sweep rather than returning early', async () => {
        // A scheduled invocation that returns before its work completes can be
        // torn down mid-pass.
        let settled = false;
        vi.mocked(runTtlSweep).mockImplementation(async () => {
            await new Promise((r) => setTimeout(r, 5));
            settled = true;
            return ttlResult;
        });

        await worker.scheduled({ cron: TTL_CRON });

        expect(settled).toBe(true);
    });

    describe('enrichment pending marker', () => {
        const marked = { [ENRICHMENT_PENDING_KEY]: '1' };

        it('skips the sweep when nothing is marked pending', async () => {
            await worker.scheduled({ cron: ENRICHMENT_CRON }, { OAUTH_KV: fakeKv() });

            expect(runEnrichmentSweep).not.toHaveBeenCalled();
        });

        it('sweeps when marked, and clears the marker once nothing remains', async () => {
            const kv = fakeKv(marked);

            await worker.scheduled({ cron: ENRICHMENT_CRON }, { OAUTH_KV: kv });

            expect(runEnrichmentSweep).toHaveBeenCalledTimes(1);
            expect(kv.data.has(ENRICHMENT_PENDING_KEY)).toBe(false);
        });

        it.each([
            ['a reply is still pending', { examined: 1, stillPending: 1 }],
            ['an attempt failed', { examined: 1, errors: 1 }],
            ['scoring is not configured', { examined: 1, notConfigured: 1 }],
            ['the batch was full', { examined: 100, scored: 100 }],
        ])('keeps the marker when %s', async (_name, counts) => {
            vi.mocked(runEnrichmentSweep).mockResolvedValue({ ...enrichmentResult, ...counts });
            const kv = fakeKv(marked);

            await worker.scheduled({ cron: ENRICHMENT_CRON }, { OAUTH_KV: kv });

            expect(kv.data.has(ENRICHMENT_PENDING_KEY)).toBe(true);
        });

        it('keeps the marker when the sweep throws', async () => {
            vi.mocked(runEnrichmentSweep).mockRejectedValue(new Error('neon down'));
            const kv = fakeKv(marked);

            await worker.scheduled({ cron: ENRICHMENT_CRON }, { OAUTH_KV: kv });

            expect(kv.data.has(ENRICHMENT_PENDING_KEY)).toBe(true);
        });

        it('keeps a marker written while the sweep is running', async () => {
            const kv = fakeKv(marked);
            vi.mocked(runEnrichmentSweep).mockImplementation(async () => {
                await markEnrichmentPending();
                return enrichmentResult;
            });

            await worker.scheduled({ cron: ENRICHMENT_CRON }, { OAUTH_KV: kv });

            expect(kv.data.has(ENRICHMENT_PENDING_KEY)).toBe(true);
        });

        it('sweeps when the marker cannot be read', async () => {
            const kv = fakeKv();
            kv.get.mockRejectedValue(new Error('kv down'));

            await worker.scheduled({ cron: ENRICHMENT_CRON }, { OAUTH_KV: kv });

            expect(runEnrichmentSweep).toHaveBeenCalledTimes(1);
        });

        it('sweeps on the hourly cron even with no marker', async () => {
            await worker.scheduled({ cron: TTL_CRON }, { OAUTH_KV: fakeKv() });

            expect(runEnrichmentSweep).toHaveBeenCalledTimes(1);
        });
    });
});
