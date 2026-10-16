import { describe, it, expect, vi, beforeEach } from 'vitest';
import { antiphonyError, antiphonyOk } from '../../../testing/factories.js';
import { jsonRequest, systemAuth } from '../../../testing/requests.js';

/**
 * Tests for `POST /api/v1/system/replies` (system-auth create-reply, for
 * apps/telephony's IVR flow — no user session bearer available). Mirrors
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

vi.mock('../../../lib/auth/session-verifier.js', () =>
    import('../../../testing/session.js').then((m) => m.sessionVerifierModule()),
);

const { app } = await import('../../../app.js');
const { createReplyOrchestrated } = await import('../../../lib/reply-creation.js');
const { checkIdempotency, failIdempotency } = await import('../../../lib/idempotency.js');

beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(checkIdempotency).mockResolvedValue(null);
});

describe('POST /api/v1/system/replies', () => {
    it('401s without a valid system token', async () => {
        systemAuth(); // stub the secret, so the missing header is what fails and not the config
        const res = await app().request(
            '/api/v1/system/replies',
            jsonRequest('POST', { authorUid: 'u-1', parentPostId: 'p1', text: 'hi' }),
        );
        expect(res.status).toBe(401);
        expect(createReplyOrchestrated).not.toHaveBeenCalled();
    });

    it('503s when SYSTEM_AUTH_TOKEN is unset (fail-closed)', async () => {
        const headers = systemAuth();
        vi.stubEnv('SYSTEM_AUTH_TOKEN', undefined);
        const res = await app().request(
            '/api/v1/system/replies',
            jsonRequest('POST', { authorUid: 'u-1', parentPostId: 'p1', text: 'hi' }, headers),
        );
        expect(res.status).toBe(503);
    });

    it('creates a reply on behalf of the resolved authorUid', async () => {
        vi.mocked(createReplyOrchestrated).mockResolvedValue(antiphonyOk({ postId: 'r1' }));

        const res = await app().request(
            '/api/v1/system/replies',
            jsonRequest('POST', { authorUid: 'phone-resolved-uid', parentPostId: 'p1', text: 'voicemail transcript' }, systemAuth()),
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
            jsonRequest('POST', { authorUid: 'u-1', parentPostId: 'p1', text: '' }, systemAuth()),
        );
        expect(res.status).toBe(400);
        expect(createReplyOrchestrated).not.toHaveBeenCalled();
    });

    it('relays an upstream error and clears the idempotency key', async () => {
        vi.mocked(createReplyOrchestrated).mockResolvedValue(antiphonyError(404, 'Post not found'));

        const res = await app().request(
            '/api/v1/system/replies',
            jsonRequest('POST', { authorUid: 'u-1', parentPostId: 'missing', text: 'hi' }, systemAuth()),
        );

        expect(res.status).toBe(404);
        expect(failIdempotency).toHaveBeenCalledWith(expect.anything(), 'u-1');
    });
});
