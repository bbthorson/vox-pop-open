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
const refreshBlueskyHandle = vi.fn();
vi.mock('../../outbound/postgres/user-identity-write.js', () => ({
    findUserByDid,
    ensureUserStub,
    updateUserProfile,
    purgeOrphanedUser,
    refreshBlueskyHandle,
}));

// The network-profile prefill, mocked at its module: its own fetches are
// covered by `atproto-profile-import.test.ts`.
const importAtprotoProfile = vi.fn();
vi.mock('../../../lib/atproto-profile-import.js', () => ({ importAtprotoProfile }));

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
        // Nothing to import unless a test says otherwise.
        importAtprotoProfile.mockResolvedValue({});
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

    it('existing user: returns the uid, isNewUser false, no profile writes, NO custom token', async () => {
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
        expect(updateUserProfile).not.toHaveBeenCalled();
        expect(importAtprotoProfile).not.toHaveBeenCalled();
    });

    it('existing user: refreshes the stored handle to the one just verified', async () => {
        findUserByDid.mockResolvedValueOnce('existing-uid');
        refreshBlueskyHandle.mockResolvedValueOnce(true);

        const res = await post(JSON.stringify({ did: 'did:plc:abc', handle: 'brad.example.com' }));

        expect(res.status).toBe(200);
        expect(refreshBlueskyHandle).toHaveBeenCalledWith('existing-uid', {
            did: 'did:plc:abc',
            handle: 'brad.example.com',
        });
    });

    it('existing user: still signs in when the handle refresh fails', async () => {
        findUserByDid.mockResolvedValueOnce('existing-uid');
        refreshBlueskyHandle.mockRejectedValueOnce(new Error('database offline'));

        const res = await post(validBody);

        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ success: true, data: { uid: 'existing-uid', isNewUser: false } });
    });

    it('existing user: leaves the stored handle alone when none verified', async () => {
        // No handle can mean a transient resolution failure, so the stored one
        // is kept rather than cleared.
        findUserByDid.mockResolvedValueOnce('existing-uid');

        const res = await post(JSON.stringify({ did: 'did:plc:abc', handle: '' }));

        expect(res.status).toBe(200);
        expect(refreshBlueskyHandle).not.toHaveBeenCalled();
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

    it('new user: prefills display name, bio and avatar from the network profile', async () => {
        findUserByDid.mockResolvedValueOnce(null);
        createAuthUser.mockResolvedValueOnce('new-uid');
        ensureUserStub.mockResolvedValueOnce(true);
        updateUserProfile.mockResolvedValue(undefined);
        const imported = {
            displayName: 'Brad Thorson',
            bio: 'Podcaster.',
            avatarUrl: 'https://avatars.voxpop.audio/avatars/new-uid_1.jpg',
        };
        importAtprotoProfile.mockResolvedValueOnce(imported);

        const res = await post(validBody);

        expect(res.status).toBe(200);
        expect(importAtprotoProfile).toHaveBeenCalledWith('new-uid', 'did:plc:abc', expect.anything());
        // After the handle claim, as its own write: the import overrides the
        // display name derived from the handle.
        expect(updateUserProfile).toHaveBeenNthCalledWith(2, 'new-uid', imported);
    });

    it('new user: a failed prefill keeps the account and its derived defaults', async () => {
        findUserByDid.mockResolvedValueOnce(null);
        createAuthUser.mockResolvedValueOnce('new-uid');
        ensureUserStub.mockResolvedValueOnce(true);
        updateUserProfile.mockResolvedValueOnce(undefined);
        importAtprotoProfile.mockRejectedValueOnce(new Error('appview down'));

        const res = await post(validBody);

        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ success: true, data: { uid: 'new-uid', isNewUser: true } });
        expect(updateUserProfile).toHaveBeenCalledTimes(1);
        expect(deleteAuthUser).not.toHaveBeenCalled();
        expect(purgeOrphanedUser).not.toHaveBeenCalled();
    });

    // `@bbthorson/atproto-cf-auth` drops a handle that does not verify both
    // ways, and apps/web sent `handle: ''` for it: this route 400'd, and the
    // person could not sign in at all. The DID is what sign-in proves.
    describe('a sign-in whose handle did not verify', () => {
        it.each([
            ['an empty handle', { did: 'did:plc:abc', handle: '' }],
            ['no handle at all', { did: 'did:plc:abc' }],
        ])('signs in a returning user with %s', async (_label, body) => {
            findUserByDid.mockResolvedValueOnce('existing-uid');

            const res = await post(JSON.stringify(body));

            expect(res.status).toBe(200);
            expect(await res.json()).toEqual({ success: true, data: { uid: 'existing-uid', isNewUser: false } });
        });

        it('creates a did:plc account with the uid-derived handle', async () => {
            findUserByDid.mockResolvedValueOnce(null);
            createAuthUser.mockResolvedValueOnce('abcdef0123456789xyz');
            ensureUserStub.mockResolvedValueOnce(true);
            updateUserProfile.mockResolvedValueOnce(undefined);

            const res = await post(JSON.stringify({ did: 'did:plc:abc' }));

            expect(res.status).toBe(200);
            expect(updateUserProfile).toHaveBeenCalledTimes(1);
            expect(updateUserProfile).toHaveBeenCalledWith('abcdef0123456789xyz', {
                handle: 'user_abcdef012345678',
                displayName: null,
                bluesky: { handle: null, did: 'did:plc:abc' },
            });
        });

        it('creates a did:web account named after its host', async () => {
            findUserByDid.mockResolvedValueOnce(null);
            createAuthUser.mockResolvedValueOnce('new-uid');
            ensureUserStub.mockResolvedValueOnce(true);
            updateUserProfile.mockResolvedValueOnce(undefined);

            const res = await post(JSON.stringify({ did: 'did:web:alice.example.com', handle: '' }));

            expect(res.status).toBe(200);
            expect(updateUserProfile).toHaveBeenCalledWith('new-uid', {
                handle: 'alice',
                displayName: 'alice',
                bluesky: { handle: null, did: 'did:web:alice.example.com' },
            });
        });

        it('reads a did:web host with a percent-encoded port', async () => {
            findUserByDid.mockResolvedValueOnce(null);
            createAuthUser.mockResolvedValueOnce('new-uid');
            ensureUserStub.mockResolvedValueOnce(true);
            updateUserProfile.mockResolvedValueOnce(undefined);

            const res = await post(JSON.stringify({ did: 'did:web:pds.example.com%3A8443' }));

            expect(res.status).toBe(200);
            expect(updateUserProfile).toHaveBeenCalledWith(
                'new-uid',
                expect.objectContaining({ handle: 'pds', displayName: 'pds' }),
            );
        });
    });

    it('creates a did:web account that does have a verified handle from the handle', async () => {
        findUserByDid.mockResolvedValueOnce(null);
        createAuthUser.mockResolvedValueOnce('new-uid');
        ensureUserStub.mockResolvedValueOnce(true);
        updateUserProfile.mockResolvedValueOnce(undefined);

        const res = await post(JSON.stringify({ did: 'did:web:example.com', handle: 'carol.example.com' }));

        expect(res.status).toBe(200);
        expect(updateUserProfile).toHaveBeenCalledWith('new-uid', {
            handle: 'carol',
            displayName: 'carol',
            bluesky: { handle: 'carol.example.com', did: 'did:web:example.com' },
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
