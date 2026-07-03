import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Tests for `POST /api/v1/replies` (user-auth create-reply). The orchestration
 * itself (`createReplyOrchestrated`) is unit-tested separately in
 * `reply-creation.test.ts` — these tests cover the route's own concerns:
 * auth, body validation, and idempotency wiring.
 */

vi.mock('../../../lib/reply-creation.js', () => ({
    createReplyOrchestrated: vi.fn(),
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
const { createReplyOrchestrated } = await import('../../../lib/reply-creation.js');
const { checkIdempotency, failIdempotency } = await import('../../../lib/idempotency.js');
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

describe('POST /api/v1/replies', () => {
    it('401s without auth', async () => {
        const res = await app().request('/api/v1/replies', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ parentPostId: 'p1', text: 'hi' }),
        });
        expect(res.status).toBe(401);
        expect(createReplyOrchestrated).not.toHaveBeenCalled();
    });

    it('creates a reply: passes the acting actor + parentPostId through to the orchestration', async () => {
        vi.mocked(createReplyOrchestrated).mockResolvedValue({ ok: true, status: 200, data: { postId: 'r1' } });

        const res = await app().request('/api/v1/replies', jsonInit({ parentPostId: 'p1', text: 'my answer' }));

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body).toEqual({ success: true, data: { postId: 'r1' } });

        expect(createReplyOrchestrated).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ authorUid: 'u-1', parentPostId: 'p1', text: 'my answer' }),
        );
    });

    it('400s when neither text nor embed is present', async () => {
        const res = await app().request('/api/v1/replies', jsonInit({ parentPostId: 'p1', text: '' }));
        expect(res.status).toBe(400);
        expect(createReplyOrchestrated).not.toHaveBeenCalled();
    });

    it('400s when parentPostId is missing', async () => {
        const res = await app().request('/api/v1/replies', jsonInit({ text: 'hi' }));
        expect(res.status).toBe(400);
        expect(createReplyOrchestrated).not.toHaveBeenCalled();
    });

    it('relays a 403 gating rejection verbatim and clears the idempotency key', async () => {
        vi.mocked(createReplyOrchestrated).mockResolvedValue({
            ok: false,
            status: 403,
            errorBody: { success: false, error: { message: 'Only the thread participants can reply here' }, requestId: 'r' },
        });

        const res = await app().request('/api/v1/replies', jsonInit({ parentPostId: 'r1', text: 'hi' }));

        expect(res.status).toBe(403);
        const body = await res.json();
        expect(body.error.message).toBe('Only the thread participants can reply here');
        expect(failIdempotency).toHaveBeenCalled();
    });

    it('relays a 404 when the parent is missing', async () => {
        vi.mocked(createReplyOrchestrated).mockResolvedValue({
            ok: false,
            status: 404,
            errorBody: { success: false, error: { message: 'Post not found' }, requestId: 'r' },
        });

        const res = await app().request('/api/v1/replies', jsonInit({ parentPostId: 'missing', text: 'hi' }));
        expect(res.status).toBe(404);
    });
});
