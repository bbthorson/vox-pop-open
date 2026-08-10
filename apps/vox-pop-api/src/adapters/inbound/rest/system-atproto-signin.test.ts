import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ConflictError } from 'shared/errors';

/**
 * Tests for `POST /api/v1/system/atproto/signin` (Stream 4 F7 A2).
 *
 * System-auth-gated. Two flows, neither of which issues a credential (identity
 * phase 4 — the caller takes the uid and mints separately):
 *   - Existing user (findUserByDid hits) → uid, isNewUser false. No writes.
 *   - New user → createUser → ensureUserStub → claim a handle (with
 *     collision fallback) → link identity → uid, isNewUser true.
 *
 * On failure after the Auth user is created, the route best-effort cleans
 * up the orphan (Auth user + Firestore docs) so the DID can be retried. It
 * does NOT seed an inbox prompt (deferred to telephony — A2 decision), so
 * the cleanup batch does not touch `prompts/`.
 */

const findUserByDid = vi.fn();
const ensureUserStub = vi.fn();
const updateUserProfile = vi.fn();
// `purgeOrphanedUser` owns the Firestore half of the failed-signup rollback
// (the `users` + `handles` batch delete). This test asserts the route
// delegates to it; the batching itself belongs to `user-identity-write.ts`.
const purgeOrphanedUser = vi.fn();
vi.mock('../../outbound/firebase/user-identity-write.js', () => ({
    findUserByDid,
    ensureUserStub,
    updateUserProfile,
    purgeOrphanedUser,
}));

// The Firebase Auth calls reach `getAdminAuth()` through the real
// `user-auth.js` store, which is deliberately left unmocked so these still
// assert the SDK-level calls the route ultimately makes.
//
// `createCustomToken` is mocked but never expected to fire: identity phase 4
// took the custom-token mint off this route, and asserting that the SDK method
// is untouched is what keeps the `signBlob` grant genuinely retired rather than
// merely unused today.
const createUser = vi.fn();
const createCustomToken = vi.fn();
const deleteUser = vi.fn();

vi.mock('../../../lib/firebase-admin.js', () => ({
    getAdminDb: () => ({}),
    getAdmin: () => ({}),
    getAdminAuth: () => ({ createUser, createCustomToken, deleteUser }),
    isUsingEmulator: () => false,
}));

vi.mock('../../../lib/auth/session-verifier.js', () => ({
    sessionVerifier: { verifyToken: vi.fn() },
}));

process.env.LOG_LEVEL = 'silent';
process.env.SYSTEM_AUTH_TOKEN = 'test-system-token-abcdef-1234567'; // 32 chars

const { app } = await import('../../../app.js');

const withSystemAuth = (extra: Record<string, string> = {}) => ({
    authorization: 'Bearer test-system-token-abcdef-1234567',
    'content-type': 'application/json',
    ...extra,
});

const validBody = JSON.stringify({ did: 'did:plc:abc', handle: 'brad.bsky.social' });

function post(body: string, headers = withSystemAuth()) {
    return app().request('/api/v1/system/atproto/signin', { method: 'POST', headers, body });
}

describe('POST /api/v1/system/atproto/signin', () => {
    beforeEach(() => {
        vi.resetAllMocks();
    });

    it('401s without system-auth', async () => {
        const res = await app().request('/api/v1/system/atproto/signin', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: validBody,
        });
        expect(res.status).toBe(401);
        expect(findUserByDid).not.toHaveBeenCalled();
    });

    it('400s on invalid JSON body', async () => {
        const res = await post('not json');
        expect(res.status).toBe(400);
    });

    it('400s on malformed did', async () => {
        const res = await post(JSON.stringify({ did: 'plc:abc', handle: 'brad.bsky.social' }));
        expect(res.status).toBe(400);
    });

    it('existing user: returns the uid, isNewUser false, no writes, NO custom token', async () => {
        findUserByDid.mockResolvedValueOnce('existing-uid');

        const res = await post(validBody);

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body).toEqual({
            success: true,
            data: { uid: 'existing-uid', isNewUser: false },
        });
        // This route issues no credential to anybody. Both callers take the uid
        // and mint separately — see the module note.
        expect(createCustomToken).not.toHaveBeenCalled();
        expect(createUser).not.toHaveBeenCalled();
        expect(ensureUserStub).not.toHaveBeenCalled();
    });

    it('ignores a legacy mintCustomToken flag rather than honouring it', async () => {
        // A caller that predates identity phase 4 must not be able to talk this
        // route back into minting a Firebase credential. Zod strips the unknown
        // key; the assertion is that nothing downstream reads it.
        findUserByDid.mockResolvedValueOnce('existing-uid');

        const res = await post(
            JSON.stringify({ did: 'did:plc:abc', handle: 'brad.bsky.social', mintCustomToken: true }),
        );

        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({
            success: true,
            data: { uid: 'existing-uid', isNewUser: false },
        });
        expect(createCustomToken).not.toHaveBeenCalled();
    });

    it('new user: creates auth user, claims handle, links identity', async () => {
        findUserByDid.mockResolvedValueOnce(null);
        createUser.mockResolvedValueOnce({ uid: 'new-uid' });
        ensureUserStub.mockResolvedValueOnce(true);
        updateUserProfile.mockResolvedValueOnce(undefined);

        const res = await post(validBody);

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body).toEqual({
            success: true,
            data: { uid: 'new-uid', isNewUser: true },
        });
        expect(createCustomToken).not.toHaveBeenCalled();
        // Derived from 'brad.bsky.social' → base handle 'brad'. The handle
        // claim and identity link are written in the same transaction.
        expect(updateUserProfile).toHaveBeenCalledWith('new-uid', {
            handle: 'brad',
            displayName: 'brad',
            bluesky: { handle: 'brad.bsky.social', did: 'did:plc:abc' },
        });
    });

    it('new user: falls through to the next candidate on a handle collision', async () => {
        findUserByDid.mockResolvedValueOnce(null);
        createUser.mockResolvedValueOnce({ uid: 'new-uid' });
        ensureUserStub.mockResolvedValueOnce(true);
        // First candidate ('brad') is taken; second ('brad_2') succeeds.
        updateUserProfile
            .mockRejectedValueOnce(new ConflictError('Handle is already taken'))
            .mockResolvedValueOnce(undefined);

        const res = await post(validBody);

        expect(res.status).toBe(200);
        const bluesky = { handle: 'brad.bsky.social', did: 'did:plc:abc' };
        expect(updateUserProfile).toHaveBeenNthCalledWith(1, 'new-uid', {
            handle: 'brad',
            displayName: 'brad',
            bluesky,
        });
        expect(updateUserProfile).toHaveBeenNthCalledWith(2, 'new-uid', {
            handle: 'brad_2',
            displayName: 'brad',
            bluesky,
        });
    });

    // The derive path used to enforce length/charset by hand and never consult
    // RESERVED_HANDLES, so a Bluesky user at `handle.bsky.social` auto-claimed
    // the reserved handle `handle` that POST /users/me/handle 400s on.
    it('new user: skips a derived handle that is reserved', async () => {
        findUserByDid.mockResolvedValueOnce(null);
        createUser.mockResolvedValueOnce({ uid: 'new-uid' });
        ensureUserStub.mockResolvedValueOnce(true);
        updateUserProfile.mockResolvedValueOnce(undefined);

        const res = await post(
            JSON.stringify({ did: 'did:plc:abc', handle: 'handle.bsky.social' }),
        );

        expect(res.status).toBe(200);
        // 'handle' is never even attempted — the first write is the next
        // candidate, not a ConflictError retry.
        expect(updateUserProfile).toHaveBeenCalledTimes(1);
        expect(updateUserProfile).toHaveBeenCalledWith('new-uid', {
            handle: 'handle_2',
            displayName: 'handle',
            bluesky: { handle: 'handle.bsky.social', did: 'did:plc:abc' },
        });
    });

    it('500s and cleans up the orphan when provisioning fails after auth-user create', async () => {
        findUserByDid.mockResolvedValueOnce(null);
        createUser.mockResolvedValueOnce({ uid: 'orphan-uid' });
        ensureUserStub.mockRejectedValueOnce(new Error('firestore offline'));
        deleteUser.mockResolvedValueOnce(undefined);
        purgeOrphanedUser.mockResolvedValueOnce(undefined);

        const res = await post(validBody);

        expect(res.status).toBe(500);
        // Auth user is deleted, and the Firestore orphan is purged.
        expect(deleteUser).toHaveBeenCalledWith('orphan-uid');
        expect(purgeOrphanedUser).toHaveBeenCalledWith('orphan-uid');
        // No token minted on the failure path.
        expect(createCustomToken).not.toHaveBeenCalled();
    });

    it('500s when the auth-user create itself fails (no cleanup needed)', async () => {
        findUserByDid.mockResolvedValueOnce(null);
        createUser.mockRejectedValueOnce(new Error('auth unavailable'));

        const res = await post(validBody);

        expect(res.status).toBe(500);
        expect(deleteUser).not.toHaveBeenCalled();
        expect(ensureUserStub).not.toHaveBeenCalled();
    });
});
