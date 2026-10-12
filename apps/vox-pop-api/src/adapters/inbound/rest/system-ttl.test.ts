import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * Tests for `POST /api/v1/system/ttl/sweep` — the scheduler trigger for
 * `runTtlSweep()`. The sweep itself is tested against PGlite in
 * `lib/ttl-sweep.test.ts`; this file covers the route: who may call it, that a
 * body-less scheduler POST works, and that a partial sweep is a 500.
 */

vi.mock('../../../lib/ttl-sweep.js', () => ({ runTtlSweep: vi.fn() }));

vi.mock('../../../lib/auth/session-verifier.js', () => ({
    sessionVerifier: { verifyToken: vi.fn() },
}));

process.env.LOG_LEVEL = 'silent';

const { app } = await import('../../../app.js');
const { runTtlSweep } = await import('../../../lib/ttl-sweep.js');

const OPS_TOKEN = 'test-ops-token-1234567890abcdefgh';
const TELEPHONY_TOKEN = 'test-telephony-token-1234567890ab';
const PATH = '/api/v1/system/ttl/sweep';

const RESULT = {
    refreshTokens: 2,
    oauthStates: 1,
    handoffCodes: 0,
    rateLimits: 5,
    pendingUploads: 1,
    stagedObjects: 1,
    idempotencyKeys: 3,
    failed: [] as string[],
    durationMs: 9,
};

const post = (token: string | null, body?: string) =>
    app().request(PATH, {
        method: 'POST',
        headers: {
            ...(token ? { authorization: `Bearer ${token}` } : {}),
            ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        body,
    });

beforeEach(() => {
    vi.clearAllMocks();
    // Per-caller secrets, so "ops only" is tested as the route states it
    // rather than through the legacy shared token every caller falls back to.
    process.env.SYSTEM_AUTH_TOKEN_OPS = OPS_TOKEN;
    process.env.SYSTEM_AUTH_TOKEN_TELEPHONY = TELEPHONY_TOKEN;
    vi.mocked(runTtlSweep).mockResolvedValue(RESULT);
});

afterEach(() => {
    delete process.env.SYSTEM_AUTH_TOKEN_OPS;
    delete process.env.SYSTEM_AUTH_TOKEN_TELEPHONY;
});

describe('POST /api/v1/system/ttl/sweep', () => {
    it('runs the sweep for the ops caller with no body, as a scheduler sends it', async () => {
        const res = await post(OPS_TOKEN);

        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ success: true, data: RESULT });
        expect(runTtlSweep).toHaveBeenCalledOnce();
    });

    it('ignores a body rather than rejecting it', async () => {
        const res = await post(OPS_TOKEN, '{}');
        expect(res.status).toBe(200);
    });

    it('401s without a token, and does not sweep', async () => {
        const res = await post(null);
        expect(res.status).toBe(401);
        expect(runTtlSweep).not.toHaveBeenCalled();
    });

    it('401s a valid Worker secret that is not ops, and does not sweep', async () => {
        const res = await post(TELEPHONY_TOKEN);
        expect(res.status).toBe(401);
        expect(runTtlSweep).not.toHaveBeenCalled();
    });

    it('500s a partial sweep so the scheduler sees it, without hiding what failed', async () => {
        vi.mocked(runTtlSweep).mockResolvedValue({ ...RESULT, failed: ['rate_limits'] });

        const res = await post(OPS_TOKEN);

        expect(res.status).toBe(500);
        const body = await res.json();
        expect(body.success).toBe(false);
        expect(body.error.message).toBe('Sweep completed with failures');
    });

    it('500s with an envelope when the sweep throws', async () => {
        vi.mocked(runTtlSweep).mockRejectedValue(new Error('database down'));

        const res = await post(OPS_TOKEN);

        expect(res.status).toBe(500);
        const body = await res.json();
        expect(body).toMatchObject({ success: false, error: { message: 'Sweep failed' } });
        expect(typeof body.requestId).toBe('string');
    });
});
