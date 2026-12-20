import { describe, it, expect, vi, beforeEach } from 'vitest';
import { asUser } from '../../../testing/requests.js';

/**
 * Tests for `POST /api/v1/atproto/disconnect` (Stream 4 F7 H).
 *
 * The route is three lines, and the only thing worth pinning is the thing that
 * would be a security bug if it broke: the uid it unlinks comes from the
 * verified token, never from the request. An `/atproto/disconnect` that took a
 * uid would let any signed-in user tear the Bluesky identity off any account.
 */

vi.mock('../../outbound/postgres/user-identity-write.js', () => ({
    removeBlueskyIdentity: vi.fn(),
    updateUserProfile: vi.fn(),
    claimHandle: vi.fn(),
    resolveHandleOwner: vi.fn(),
    deactivateUser: vi.fn(),
}));

vi.mock('../../outbound/postgres/user-profile-read.js', () => ({
    loadUserProfile: vi.fn(),
    loadUserProfiles: vi.fn(),
    getUserProfileByHandle: vi.fn(),
    getLinkedDid: vi.fn(),
    listAllHandles: vi.fn(),
}));

vi.mock('../../outbound/postgres/atproto-oauth-store.js', () => ({
    readOAuthState: vi.fn(),
    writeOAuthState: vi.fn(),
    deleteOAuthState: vi.fn(),
    deleteOAuthSessionForDid: vi.fn(),
    writeHandoffCode: vi.fn(),
    consumeHandoffCode: vi.fn(),
    writeResponderHandoff: vi.fn(),
    consumeResponderHandoff: vi.fn(),
}));

vi.mock('../../../lib/auth/session-verifier.js', () =>
    import('../../../testing/session.js').then((m) => m.sessionVerifierModule()),
);

const { app } = await import('../../../app.js');
const { removeBlueskyIdentity } = await import('../../outbound/postgres/user-identity-write.js');
const { getLinkedDid } = await import('../../outbound/postgres/user-profile-read.js');
const { deleteOAuthSessionForDid } = await import('../../outbound/postgres/atproto-oauth-store.js');

describe('POST /api/v1/atproto/disconnect', () => {
    beforeEach(() => {
        vi.resetAllMocks();
    });

    it("unlinks the TOKEN's uid and deletes any kept OAuth session for its DID", async () => {
        vi.mocked(getLinkedDid).mockResolvedValue('did:plc:brad');
        const res = await app().request('/api/v1/atproto/disconnect', {
            method: 'POST',
            headers: asUser('u-brad'),
        });

        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ success: true, data: null });
        expect(getLinkedDid).toHaveBeenCalledWith('u-brad');
        expect(deleteOAuthSessionForDid).toHaveBeenCalledWith('did:plc:brad');
        expect(removeBlueskyIdentity).toHaveBeenCalledWith('u-brad');
    });

    it('401s without auth, touching nothing', async () => {
        const res = await app().request('/api/v1/atproto/disconnect', { method: 'POST' });

        expect(res.status).toBe(401);
        expect(deleteOAuthSessionForDid).not.toHaveBeenCalled();
        expect(removeBlueskyIdentity).not.toHaveBeenCalled();
    });
});
