import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * Tests for `POST /api/v1/system/replies` (system-auth create-reply, for
 * apps/telephony's IVR flow — no Firebase bearer available). Mirrors
 * `connectors-system.test.ts`'s `SYSTEM_AUTH_TOKEN` setup. The orchestration
 * itself is unit-tested separately in `reply-creation.test.ts`.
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

const SYSTEM_TOKEN = 'test-system-token-1234567890abcd'; // 32 chars
const sysAuth = { authorization: `Bearer ${SYSTEM_TOKEN}` };

const jsonInit = (body: unknown, extra: Record<string, string> = {}) => ({
    method: 'POST' as const,
    headers: { 'content-type': 'application/json', ...sysAuth, ...extra },
    body: JSON.stringify(body),
});

const originalToken = process.env.SYSTEM_AUTH_TOKEN;
beforeEach(() => {
    vi.resetAllMocks();
    process.env.SYSTEM_AUTH_TOKEN = SYSTEM_TOKEN;
    vi.mocked(checkIdempotency).mockResolvedValue(null);
});
afterEach(() => {
    process.env.SYSTEM_AUTH_TOKEN = originalToken;
});

describe('POST /api/v1/system/replies', () => {
    it('401s without a valid system token', async () => {
        const res = await app().request('/api/v1/system/replies', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ authorUid: 'u-1', parentPostId: 'p1', text: 'hi' }),
        });
        expect(res.status).toBe(401);
        expect(createReplyOrchestrated).not.toHaveBeenCalled();
    });

    it('503s when SYSTEM_AUTH_TOKEN is unset (fail-closed)', async () => {
        delete process.env.SYSTEM_AUTH_TOKEN;
        const res = await app().request(
            '/api/v1/system/replies',
            jsonInit({ authorUid: 'u-1', parentPostId: 'p1', text: 'hi' }),
        );
        expect(res.status).toBe(503);
    });

    it('creates a reply on behalf of the resolved authorUid', async () => {
        vi.mocked(createReplyOrchestrated).mockResolvedValue({ ok: true, status: 200, data: { postId: 'r1' } });

        const res = await app().request(
            '/api/v1/system/replies',
            jsonInit({ authorUid: 'phone-resolved-uid', parentPostId: 'p1', text: 'voicemail transcript' }),
        );

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body).toEqual({ success: true, data: { postId: 'r1' } });

        expect(createReplyOrchestrated).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ authorUid: 'phone-resolved-uid', parentPostId: 'p1' }),
        );
        // Idempotency is namespaced by the resolved authorUid, not the caller's identity.
        expect(checkIdempotency).toHaveBeenCalledWith(expect.anything(), 'phone-resolved-uid');
    });

    it('400s when neither text nor embed is present', async () => {
        const res = await app().request(
            '/api/v1/system/replies',
            jsonInit({ authorUid: 'u-1', parentPostId: 'p1', text: '' }),
        );
        expect(res.status).toBe(400);
        expect(createReplyOrchestrated).not.toHaveBeenCalled();
    });

    it('relays an upstream error and clears the idempotency key', async () => {
        vi.mocked(createReplyOrchestrated).mockResolvedValue({
            ok: false,
            status: 404,
            errorBody: { success: false, error: { message: 'Post not found' }, requestId: 'r' },
        });

        const res = await app().request(
            '/api/v1/system/replies',
            jsonInit({ authorUid: 'u-1', parentPostId: 'missing', text: 'hi' }),
        );

        expect(res.status).toBe(404);
        expect(failIdempotency).toHaveBeenCalledWith(expect.anything(), 'u-1');
    });
});
