import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Tests for the viewer's own account surface on the Vox Pop BFF — `GET
 * /api/v1/users/me` (Stream 4 F5) plus the four writes that took the BROWSER off
 * core-api in F7 H (PATCH /me, the handle claim + availability check, and
 * account deactivation).
 *
 * The read pins two behaviours:
 *
 *  1. It is **viewer-scoped**: the uid comes from the verified token and there is
 *     no addressable `/users/{uid}` form, so profiles cannot be enumerated.
 *  2. A missing profile is **200 + null**, not 404. "Signed in but not yet
 *     onboarded" is a routine state that `requireProfile()` handles by
 *     redirecting to /onboard; modelling it as an error would make a normal flow
 *     look like a fault.
 *
 * The writes pin the same viewer-scoping (every one of them acts on the token's
 * uid and takes no uid from the caller) plus the conflict semantics that make a
 * handle a handle.
 */

vi.mock('../../outbound/postgres/user-profile-read.js', () => ({
    loadUserProfile: vi.fn(),
    loadUserProfiles: vi.fn(),
}));

vi.mock('../../outbound/postgres/user-identity-write.js', () => ({
    updateUserProfile: vi.fn(),
    claimHandle: vi.fn(),
    resolveHandleOwner: vi.fn(),
    deactivateUser: vi.fn(),
    removeBlueskyIdentity: vi.fn(),
}));

// `user-auth.js` carries more than the two phone helpers the unlink route uses,
// and `app.js` pulls the whole module in through bindings — so the factory has
// to name every export the import graph touches, not just the ones under test.
vi.mock('../../outbound/postgres/user-auth.js', () => ({
    unbindPhoneFromAuthUser: vi.fn(),
    authUserHasBlueskyIdentity: vi.fn(),
    createAuthUser: vi.fn(),
    ensureAuthUser: vi.fn(),
    findOrCreateAuthUserByPhone: vi.fn(),
    bindPhoneToAuthUser: vi.fn(),
    revokeUserSessions: vi.fn(),
    deleteAuthUser: vi.fn(),
}));

vi.mock('../../../lib/auth/session-verifier.js', () => ({
    sessionVerifier: { verifyToken: vi.fn() },
}));


process.env.LOG_LEVEL = 'silent';

const { app } = await import('../../../app.js');
const { loadUserProfile } = await import('../../outbound/postgres/user-profile-read.js');
const { updateUserProfile, claimHandle, resolveHandleOwner, deactivateUser } = await import(
    '../../outbound/postgres/user-identity-write.js'
);
const { unbindPhoneFromAuthUser, authUserHasBlueskyIdentity } = await import(
    '../../outbound/postgres/user-auth.js'
);
const { sessionVerifier } = await import('../../../lib/auth/session-verifier.js');
const { ConflictError } = await import('shared/errors');

function mkProfile(id: string) {
    return {
        id,
        handle: 'brad',
        bio: null,
        createdAt: new Date().toISOString(),
        stats: { followers: 0, following: 0, prompts: 0 },
    } as unknown as Awaited<ReturnType<typeof loadUserProfile>>;
}

const authed = (method: string, body?: unknown) => ({
    method,
    headers: {
        authorization: 'Bearer t',
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});

describe('GET /api/v1/users/me', () => {
    beforeEach(() => {
        vi.resetAllMocks();
    });

    it("returns the viewer's own profile, keyed off the verified token", async () => {
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-brad', audience: 'creator' });
        vi.mocked(loadUserProfile).mockResolvedValue(mkProfile('u-brad'));

        const res = await app().request('/api/v1/users/me', {
            headers: { authorization: 'Bearer t' },
        });

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.success).toBe(true);
        expect(body.data.id).toBe('u-brad');
        // The uid is never taken from the request — that's the whole point.
        expect(loadUserProfile).toHaveBeenCalledWith('u-brad');
    });

    it('returns 200 with null when the viewer has no profile yet (not onboarded)', async () => {
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-new', audience: 'creator' });
        vi.mocked(loadUserProfile).mockResolvedValue(null);

        const res = await app().request('/api/v1/users/me', {
            headers: { authorization: 'Bearer t' },
        });

        // NOT 404 — requireProfile() distinguishes "no profile" (→ /onboard)
        // from "request failed" (→ error), and a 404 would collapse the two.
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.success).toBe(true);
        expect(body.data).toBeNull();
    });

    it('401s when no auth is provided', async () => {
        const res = await app().request('/api/v1/users/me');
        expect(res.status).toBe(401);
        expect(loadUserProfile).not.toHaveBeenCalled();
    });
});

describe('PATCH /api/v1/users/me', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-brad', audience: 'creator' });
    });

    it('401s without auth', async () => {
        const res = await app().request('/api/v1/users/me', {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ displayName: 'Brad' }),
        });
        expect(res.status).toBe(401);
        expect(updateUserProfile).not.toHaveBeenCalled();
    });

    it("updates the token's uid — never a uid from the request", async () => {
        const res = await app().request(
            '/api/v1/users/me',
            authed('PATCH', { displayName: 'Brad', bio: 'hi', id: 'u-someone-else' }),
        );

        expect(res.status).toBe(200);
        const [uid, updates] = vi.mocked(updateUserProfile).mock.calls[0];
        expect(uid).toBe('u-brad');
        // `id` isn't in the schema, so Zod strips it — a caller cannot smuggle a
        // target uid into the body of a route that updates "me".
        expect(updates).toEqual({ displayName: 'Brad', bio: 'hi' });
    });

    it('409s when the requested handle belongs to someone else', async () => {
        vi.mocked(updateUserProfile).mockRejectedValue(new ConflictError('Handle is already taken'));

        const res = await app().request('/api/v1/users/me', authed('PATCH', { handle: 'taken' }));

        expect(res.status).toBe(409);
    });

    it('is a no-op success when every field is absent', async () => {
        const res = await app().request('/api/v1/users/me', authed('PATCH', {}));

        expect(res.status).toBe(200);
        // No Firestore write for a body that asks for nothing.
        expect(updateUserProfile).not.toHaveBeenCalled();
    });

    it('400s on a malformed field (bio over the shared schema max)', async () => {
        const res = await app().request('/api/v1/users/me', authed('PATCH', { bio: 'x'.repeat(200) }));

        expect(res.status).toBe(400);
        expect(updateUserProfile).not.toHaveBeenCalled();
    });
});

describe('GET /api/v1/users/me/handle/available', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-brad', audience: 'creator' });
    });

    it('reports a free handle as available', async () => {
        vi.mocked(resolveHandleOwner).mockResolvedValue(null);

        const res = await app().request('/api/v1/users/me/handle/available?candidate=brad', authed('GET'));

        expect(res.status).toBe(200);
        expect((await res.json()).data).toEqual({ available: true });
    });

    it("reports the viewer's OWN handle as available AND owned — re-affirming your name is not a conflict", async () => {
        vi.mocked(resolveHandleOwner).mockResolvedValue('u-brad');

        const res = await app().request('/api/v1/users/me/handle/available?candidate=brad', authed('GET'));

        expect((await res.json()).data).toEqual({ available: true, owned: true });
    });

    it("reports someone else's handle as taken", async () => {
        vi.mocked(resolveHandleOwner).mockResolvedValue('u-other');

        const res = await app().request('/api/v1/users/me/handle/available?candidate=brad', authed('GET'));

        expect((await res.json()).data).toEqual({ available: false, reason: 'taken' });
    });

    // A half-typed handle is a 200 `invalid`, not a 400: the caller is typing
    // into a text box, and a validation ERROR per keystroke is not an API fault.
    it.each([
        ['too short', 'ab'],
        ['illegal characters', 'br@d'],
        ['reserved', 'me'],
        ['absent', undefined],
    ])('reports %s as invalid, without a lookup', async (_label, candidate) => {
        const qs = candidate === undefined ? '' : `?candidate=${encodeURIComponent(candidate)}`;
        const res = await app().request(`/api/v1/users/me/handle/available${qs}`, authed('GET'));

        expect(res.status).toBe(200);
        expect((await res.json()).data).toEqual({ available: false, reason: 'invalid' });
        expect(resolveHandleOwner).not.toHaveBeenCalled();
    });
});

describe('POST /api/v1/users/me/handle', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-brad', audience: 'creator' });
    });

    it('claims the handle for the token uid and echoes it back', async () => {
        const res = await app().request('/api/v1/users/me/handle', authed('POST', { handle: 'brad' }));

        expect(res.status).toBe(200);
        expect((await res.json()).data).toEqual({ handle: 'brad' });
        expect(claimHandle).toHaveBeenCalledWith('u-brad', 'brad');
    });

    it('lowercases the candidate — handles are case-insensitive identities', async () => {
        await app().request('/api/v1/users/me/handle', authed('POST', { handle: 'BRAD' }));

        expect(claimHandle).toHaveBeenCalledWith('u-brad', 'brad');
    });

    it('409s when someone else holds it', async () => {
        vi.mocked(claimHandle).mockRejectedValue(new ConflictError('Handle is already taken'));

        const res = await app().request('/api/v1/users/me/handle', authed('POST', { handle: 'taken' }));

        expect(res.status).toBe(409);
    });

    // Same rules as the availability check above — they share one schema on
    // purpose, so a candidate that reads as available can never fail at claim.
    it('400s on a reserved handle that would shadow a literal route', async () => {
        const res = await app().request('/api/v1/users/me/handle', authed('POST', { handle: 'me' }));

        expect(res.status).toBe(400);
        expect(claimHandle).not.toHaveBeenCalled();
    });
});

describe('POST /api/v1/users/me/delete', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-brad', audience: 'creator' });
    });

    it('deactivates the token uid on an explicit confirmation', async () => {
        const res = await app().request('/api/v1/users/me/delete', authed('POST', { confirm: true }));

        expect(res.status).toBe(200);
        expect(deactivateUser).toHaveBeenCalledWith('u-brad');
    });

    it.each([
        ['an empty body', {}],
        ['confirm: false', { confirm: false }],
    ])('refuses to deactivate on %s', async (_label, body) => {
        const res = await app().request('/api/v1/users/me/delete', authed('POST', body));

        expect(res.status).toBe(400);
        expect(deactivateUser).not.toHaveBeenCalled();
    });

    it('401s without auth', async () => {
        const res = await app().request('/api/v1/users/me/delete', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ confirm: true }),
        });
        expect(res.status).toBe(401);
        expect(deactivateUser).not.toHaveBeenCalled();
    });
});

describe('DELETE /api/v1/users/me/phone', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-brad', audience: 'creator' });
        vi.mocked(unbindPhoneFromAuthUser).mockResolvedValue({ cleared: true });
    });

    it('unlinks the token uid when a Bluesky identity remains', async () => {
        vi.mocked(authUserHasBlueskyIdentity).mockResolvedValue(true);

        const res = await app().request('/api/v1/users/me/phone', authed('DELETE'));

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.success).toBe(true);
        expect(body.data).toEqual({ phoneNumber: null });
        // Viewer-scoped like every other write on this surface.
        expect(unbindPhoneFromAuthUser).toHaveBeenCalledWith('u-brad');
    });

    it('is idempotent — a second unlink with nothing on file still succeeds', async () => {
        vi.mocked(authUserHasBlueskyIdentity).mockResolvedValue(true);
        vi.mocked(unbindPhoneFromAuthUser).mockResolvedValue({ cleared: false });

        const res = await app().request('/api/v1/users/me/phone', authed('DELETE'));

        // "Nothing to unlink" and "unlinked" leave the caller in the same state,
        // so they answer the same way.
        expect(res.status).toBe(200);
        expect((await res.json()).data).toEqual({ phoneNumber: null });
    });

    it('409s rather than stranding an account whose only credential is the phone', async () => {
        vi.mocked(authUserHasBlueskyIdentity).mockResolvedValue(false);

        const res = await app().request('/api/v1/users/me/phone', authed('DELETE'));

        expect(res.status).toBe(409);
        const body = await res.json();
        expect(body.success).toBe(false);
        expect(body.error.code).toBe('PHONE_IS_ONLY_CREDENTIAL');
        // The guard has to run BEFORE the write, not alongside it.
        expect(unbindPhoneFromAuthUser).not.toHaveBeenCalled();
    });

    it('401s without auth', async () => {
        const res = await app().request('/api/v1/users/me/phone', { method: 'DELETE' });

        expect(res.status).toBe(401);
        expect(unbindPhoneFromAuthUser).not.toHaveBeenCalled();
    });
});
