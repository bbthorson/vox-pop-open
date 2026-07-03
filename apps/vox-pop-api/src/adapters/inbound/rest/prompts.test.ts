import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Tests for `POST /api/v1/prompts` (create-prompt, F3 "write ops"). The
 * Antiphony write is mocked via `callAntiphonyJson` (unit-tested separately
 * in `antiphony-client.test.ts`); idempotency is mocked via its own module
 * (unit-tested separately in `idempotency.test.ts`) so these tests focus on
 * the route's own orchestration: body validation, the reply-rejection rule,
 * and error-passthrough.
 */

vi.mock('../../../lib/antiphony-client.js', () => ({
    callAntiphonyJson: vi.fn(),
}));

vi.mock('../../../lib/idempotency.js', () => ({
    checkIdempotency: vi.fn(async () => null),
    saveIdempotencyResult: vi.fn(async () => undefined),
    failIdempotency: vi.fn(async () => undefined),
    IdempotencyInProgressError: class extends Error {},
}));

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
const { callAntiphonyJson } = await import('../../../lib/antiphony-client.js');
const { checkIdempotency, failIdempotency, IdempotencyInProgressError } = await import('../../../lib/idempotency.js');
const { sessionVerifier } = await import('../../../lib/auth/session-verifier.js');

const jsonInit = (body: unknown, extra: Record<string, string> = {}) => ({
    method: 'POST' as const,
    headers: {
        'content-type': 'application/json',
        authorization: 'Bearer t',
        ...extra,
    },
    body: JSON.stringify(body),
});

beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(checkIdempotency).mockResolvedValue(null);
    vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-1' } as Awaited<
        ReturnType<typeof sessionVerifier.verifyToken>
    >);
});

describe('POST /api/v1/prompts', () => {
    it('401s without auth', async () => {
        const res = await app().request('/api/v1/prompts', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ text: 'hi' }),
        });
        expect(res.status).toBe(401);
        expect(callAntiphonyJson).not.toHaveBeenCalled();
    });

    it('creates a prompt: calls callAntiphonyJson with the acting actor and relays postId', async () => {
        vi.mocked(callAntiphonyJson).mockResolvedValue({ ok: true, status: 200, data: { postId: 'p1' } });

        const res = await app().request('/api/v1/prompts', jsonInit({ text: 'What should we build next?' }));

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body).toEqual({ success: true, data: { postId: 'p1' } });

        expect(callAntiphonyJson).toHaveBeenCalledWith(
            expect.anything(),
            'POST',
            '/api/v1/posts',
            expect.objectContaining({
                actingActor: 'u-1',
                body: expect.objectContaining({ text: 'What should we build next?' }),
            }),
        );
    });

    it('400s when the body carries a reply reference (prompts must be thread-roots)', async () => {
        const res = await app().request(
            '/api/v1/prompts',
            jsonInit({
                text: 'not a prompt',
                reply: {
                    root: { uri: 'at://u/dev.antiphony.audio.post/p1', cid: 'c1' },
                    parent: { uri: 'at://u/dev.antiphony.audio.post/p1', cid: 'c1' },
                },
            }),
        );

        expect(res.status).toBe(400);
        const body = await res.json();
        expect(body.error.message).toMatch(/reply reference/);
        expect(callAntiphonyJson).not.toHaveBeenCalled();
        expect(failIdempotency).toHaveBeenCalled();
    });

    it('400s on an empty body (no text, no embed) — CreateAudioPostRequestSchema validation', async () => {
        const res = await app().request('/api/v1/prompts', jsonInit({ text: '' }));
        expect(res.status).toBe(400);
        expect(callAntiphonyJson).not.toHaveBeenCalled();
    });

    it('relays an Antiphony error envelope + status verbatim, and clears the idempotency key', async () => {
        vi.mocked(callAntiphonyJson).mockResolvedValue({
            ok: false,
            status: 502,
            errorBody: { success: false, error: { message: 'Upstream service unavailable' }, requestId: 'req-1' },
        });

        const res = await app().request('/api/v1/prompts', jsonInit({ text: 'hi' }));

        expect(res.status).toBe(502);
        const body = await res.json();
        expect(body.error.message).toBe('Upstream service unavailable');
        expect(failIdempotency).toHaveBeenCalled();
    });

    it('409s when a concurrent request with the same idempotency key is in flight', async () => {
        vi.mocked(checkIdempotency).mockRejectedValue(new IdempotencyInProgressError());

        const res = await app().request(
            '/api/v1/prompts',
            jsonInit({ text: 'hi' }, { 'idempotency-key': 'k1' }),
        );

        expect(res.status).toBe(409);
        expect(callAntiphonyJson).not.toHaveBeenCalled();
    });

    it('replays the cached response on a repeated idempotency key', async () => {
        vi.mocked(checkIdempotency).mockResolvedValue({ cached: { success: true, data: { postId: 'p-cached' } } });

        const res = await app().request(
            '/api/v1/prompts',
            jsonInit({ text: 'hi' }, { 'idempotency-key': 'k1' }),
        );

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data.postId).toBe('p-cached');
        expect(callAntiphonyJson).not.toHaveBeenCalled();
    });
});
