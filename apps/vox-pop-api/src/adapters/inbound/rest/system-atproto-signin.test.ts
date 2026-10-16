import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ConflictError } from 'shared/errors';
import { systemAuth } from '../../../testing/requests.js';

/**
 * Tests for `POST /api/v1/system/atproto/signin` (Stream 4 F7 A2).
 *
 * System-auth-gated. Two flows, neither of which issues a credential (identity
 * phase 4 — the caller takes the uid and mints separately):
 *   - Existing user (findUserByDid hits) → uid, isNewUser false. No writes.
 *   - New user → createAuthUser → ensureUserStub → claim a handle (with
 *     collision fallback) → link identity → uid, isNewUser true.
 *
 * On failure after the Auth user is created, the route best-effort cleans
 * up the orphan (user record + handle reservation) so the DID can be retried. It
 * does NOT seed an inbox prompt (deferred to telephony — A2 decision), so
 * the cleanup batch does not touch `prompts/`.
 */

const findUserByDid = vi.fn();
const ensureUserStub = vi.fn();
const updateUserProfile = vi.fn();
// `purgeOrphanedUser` owns the profile half of the failed-signup rollback
// (the `users` + `handles` delete). This test asserts the route
// delegates to it; the batching itself belongs to `user-identity-write.ts`.
const purgeOrphanedUser = vi.fn();
vi.mock('../../outbound/postgres/user-identity-write.js', () => ({
    findUserByDid,
    ensureUserStub,
    updateUserProfile,
    purgeOrphanedUser,
}));

// The auth-record half of the flow, mocked at the Postgres adapter.
// `createAuthUser()` returns the new **uid string**.
const createAuthUser = vi.fn();
const deleteAuthUser = vi.fn();

vi.mock('../../outbound/postgres/user-auth.js', async (orig) => ({
    ...(await orig<typeof import('../../outbound/postgres/user-auth.js')>()),
    createAuthUser,
    deleteAuthUser,
}));


vi.mock('../../../lib/auth/session-verifier.js', () =>
    import('../../../testing/session.js').then((m) => m.sessionVerifierModule()),
);

const { app } = await import('../../../app.js');

// Stubs `SYSTEM_AUTH_TOKEN` and holds the matching headers. A `beforeEach`, not
// module scope: the presets undo every env stub before each test.
let sys: Record<string, string>;
beforeEach(() => {
    sys = systemAuth();
});

const withSystemAuth = (extra: Record<string, string> = {}) => ({
    ...sys,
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
        expect(createAuthUser).not.toHaveBeenCalled();
        expect(ensureUserStub).not.toHaveBeenCalled();
    });

    it('ignores a legacy mintCustomToken flag rather than honouring it', async () => {
        // A caller that predates identity phase 4 must not be able to talk this
        // route back into minting a credential. Zod strips the unknown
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
    });

    it('new user: creates auth user, claims handle, links identity', async () => {
        findUserByDid.mockResolvedValueOnce(null);
        createAuthUser.mockResolvedValueOnce('new-uid');
        ensureUserStub.mockResolvedValueOnce(true);
        updateUserProfile.mockResolvedValueOnce(undefined);

        const res = await post(validBody);

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body).toEqual({
            success: true,
            data: { uid: 'new-uid', isNewUser: true },
        });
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
        createAuthUser.mockResolvedValueOnce('new-uid');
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
        createAuthUser.mockResolvedValueOnce('new-uid');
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
        createAuthUser.mockResolvedValueOnce('orphan-uid');
        ensureUserStub.mockRejectedValueOnce(new Error('database offline'));
        deleteAuthUser.mockResolvedValueOnce(undefined);
        purgeOrphanedUser.mockResolvedValueOnce(undefined);

        const res = await post(validBody);

        expect(res.status).toBe(500);
        // User record is deleted, and the orphaned profile data is purged.
        expect(deleteAuthUser).toHaveBeenCalledWith('orphan-uid');
        expect(purgeOrphanedUser).toHaveBeenCalledWith('orphan-uid');
        // No token minted on the failure path.
    });

    it('500s when the auth-user create itself fails (no cleanup needed)', async () => {
        findUserByDid.mockResolvedValueOnce(null);
        createAuthUser.mockRejectedValueOnce(new Error('auth unavailable'));

        const res = await post(validBody);

        expect(res.status).toBe(500);
        expect(deleteAuthUser).not.toHaveBeenCalled();
        expect(ensureUserStub).not.toHaveBeenCalled();
    });
});
