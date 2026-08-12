import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Tests for `POST /api/v1/atproto/disconnect` (Stream 4 F7 H).
 *
 * The route is three lines, and the only thing worth pinning is the thing that
 * would be a security bug if it broke: the uid it unlinks comes from the
 * verified token, never from the request. An `/atproto/disconnect` that took a
 * uid would let any signed-in user tear the Bluesky identity off any account.
 */

vi.mock('../../outbound/firebase/user-identity-write.js', () => ({
    removeBlueskyIdentity: vi.fn(),
    updateUserProfile: vi.fn(),
    claimHandle: vi.fn(),
    resolveHandleOwner: vi.fn(),
    deactivateUser: vi.fn(),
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
const { removeBlueskyIdentity } = await import('../../outbound/firebase/user-identity-write.js');
const { sessionVerifier } = await import('../../../lib/auth/session-verifier.js');

describe('POST /api/v1/atproto/disconnect', () => {
    beforeEach(() => {
        vi.resetAllMocks();
    });

    it("unlinks the TOKEN's uid", async () => {
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-brad', audience: 'creator' });

        const res = await app().request('/api/v1/atproto/disconnect', {
            method: 'POST',
            headers: { authorization: 'Bearer t' },
        });

        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ success: true, data: null });
        expect(removeBlueskyIdentity).toHaveBeenCalledWith('u-brad');
    });

    it('401s without auth, touching nothing', async () => {
        const res = await app().request('/api/v1/atproto/disconnect', { method: 'POST' });

        expect(res.status).toBe(401);
        expect(removeBlueskyIdentity).not.toHaveBeenCalled();
    });
});
