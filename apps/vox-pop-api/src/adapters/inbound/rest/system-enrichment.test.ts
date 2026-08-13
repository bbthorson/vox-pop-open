import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * Tests for `POST /api/v1/system/enrichment/sweep` (tech-debt #8, archived to
 * `docs/archive/tech-debt-resolved-2026H1.md`) — the reconciliation sweep's
 * Cloud Scheduler trigger.
 */

vi.mock('../../../lib/enrichment-sweep.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../lib/enrichment-sweep.js')>();
    return { ...actual, runEnrichmentSweep: vi.fn() };
});

vi.mock('../../../lib/auth/session-verifier.js', () => ({
    sessionVerifier: { verifyToken: vi.fn() },
}));

vi.mock('../../../lib/firebase-admin.js', () => ({
    getAdminDb: () => ({ collection: () => ({ doc: () => ({}) }) }),
    getAdmin: () => ({}),
    getAdminAuth: () => ({}),
    isUsingEmulator: () => false,
}));

process.env.LOG_LEVEL = 'silent';

const { app } = await import('../../../app.js');
const { runEnrichmentSweep } = await import('../../../lib/enrichment-sweep.js');

const SYSTEM_TOKEN = 'test-system-token-1234567890abcd'; // 32 chars
const PATH = '/api/v1/system/enrichment/sweep';

const RESULT = {
    examined: 4,
    scored: 3,
    alreadyComplete: 0,
    stillPending: 1,
    unavailable: 0,
    errors: 0,
    notConfigured: 0,
    gated: 0,
    durationMs: 12,
};

/** POST the sweep route. Omit `body` entirely to mimic Cloud Scheduler. */
function post(opts: { token?: string | null; body?: string } = {}) {
    const headers: Record<string, string> = {};
    const token = opts.token === undefined ? SYSTEM_TOKEN : opts.token;
    if (token !== null) headers.authorization = `Bearer ${token}`;
    if (opts.body !== undefined) headers['content-type'] = 'application/json';
    return app().request(PATH, { method: 'POST', headers, body: opts.body });
}

beforeEach(() => {
    vi.clearAllMocks();
    process.env.SYSTEM_AUTH_TOKEN = SYSTEM_TOKEN;
    vi.mocked(runEnrichmentSweep).mockResolvedValue(RESULT);
});

afterEach(() => {
    delete process.env.SYSTEM_AUTH_TOKEN;
});

describe('POST /api/v1/system/enrichment/sweep', () => {
    // Cloud Scheduler sends no body. If that 400'd, every scheduled pass would
    // fail and the pipeline would be silently stuck — the exact failure the
    // sweep exists to prevent.
    it('runs with no body at all (the Cloud Scheduler case)', async () => {
        const res = await post();

        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ success: true, data: RESULT });
        // Called with no overrides — `runEnrichmentSweep` owns the defaults, so
        // the route must not fork them by substituting its own.
        expect(runEnrichmentSweep).toHaveBeenCalledWith({});
    });

    it('accepts an empty JSON object body', async () => {
        const res = await post({ body: '{}' });

        expect(res.status).toBe(200);
        expect(runEnrichmentSweep).toHaveBeenCalledWith({});
    });

    it('honours operator-supplied limit and concurrency', async () => {
        const res = await post({ body: JSON.stringify({ limit: 250, concurrency: 10 }) });

        expect(res.status).toBe(200);
        expect(runEnrichmentSweep).toHaveBeenCalledWith({ limit: 250, concurrency: 10 });
    });

    it('returns the pass counts so a stuck pipeline is visible without a log dive', async () => {
        vi.mocked(runEnrichmentSweep).mockResolvedValue({ ...RESULT, scored: 0, stillPending: 4 });

        const body = (await (await post()).json()) as { data: typeof RESULT };

        expect(body.data).toMatchObject({ examined: 4, scored: 0, stillPending: 4 });
    });

    describe('auth', () => {
        it('401s without a bearer', async () => {
            const res = await post({ token: null });
            expect(res.status).toBe(401);
            expect(runEnrichmentSweep).not.toHaveBeenCalled();
        });

        it('401s on a wrong token', async () => {
            const res = await post({ token: 'not-the-token-but-long-enough-here' });
            expect(res.status).toBe(401);
            expect(runEnrichmentSweep).not.toHaveBeenCalled();
        });

        it('503s when SYSTEM_AUTH_TOKEN is unset (fail-closed)', async () => {
            delete process.env.SYSTEM_AUTH_TOKEN;
            const res = await post();
            expect(res.status).toBe(503);
            expect(runEnrichmentSweep).not.toHaveBeenCalled();
        });
    });

    describe('validation', () => {
        it('400s on malformed JSON', async () => {
            const res = await post({ body: '{not json' });
            expect(res.status).toBe(400);
            expect(runEnrichmentSweep).not.toHaveBeenCalled();
        });

        it('400s on an out-of-range limit', async () => {
            const res = await post({ body: JSON.stringify({ limit: 5000 }) });
            expect(res.status).toBe(400);
            expect(runEnrichmentSweep).not.toHaveBeenCalled();
        });

        it('400s on an unknown option rather than silently ignoring it', async () => {
            // Zod strips unknown keys by default, which is how #9 and #12 shipped.
            // `.strict()` makes a typo'd operator option loud instead.
            const res = await post({ body: JSON.stringify({ limitt: 10 }) });
            expect(res.status).toBe(400);
            expect(runEnrichmentSweep).not.toHaveBeenCalled();
        });
    });

    // Scheduler retries on 5xx. Swallowing the error would make a broken sweep
    // indistinguishable from an idle one.
    it('500s when the pass throws, so Scheduler records the failure', async () => {
        vi.mocked(runEnrichmentSweep).mockRejectedValue(new Error('firestore down'));

        const res = await post();

        expect(res.status).toBe(500);
        expect((await res.json()) as { success: boolean }).toMatchObject({ success: false });
    });
});
