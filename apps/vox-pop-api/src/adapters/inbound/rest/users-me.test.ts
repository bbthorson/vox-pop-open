import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Tests for `GET /api/v1/users/me` on the Vox Pop BFF (Stream 4 F5).
 *
 * This is the last core-api read on the authenticated critical path —
 * `requireProfile()` calls it on every dashboard render — so the two behaviours
 * that matter are pinned here:
 *
 *  1. It is **viewer-scoped**: the uid comes from the verified token and there is
 *     no addressable `/users/{uid}` form, so profiles cannot be enumerated.
 *  2. A missing profile is **200 + null**, not 404. "Signed in but not yet
 *     onboarded" is a routine state that `requireProfile()` handles by
 *     redirecting to /onboard; modelling it as an error would make a normal flow
 *     look like a fault.
 */

vi.mock('../../outbound/firebase/user-profile-read.js', () => ({
    loadUserProfile: vi.fn(),
    loadUserProfiles: vi.fn(),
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
const { loadUserProfile } = await import('../../outbound/firebase/user-profile-read.js');
const { sessionVerifier } = await import('../../../lib/auth/session-verifier.js');

function mkProfile(id: string) {
    return {
        id,
        handle: 'brad',
        bio: null,
        createdAt: new Date().toISOString(),
        stats: { followers: 0, following: 0, prompts: 0 },
    } as unknown as Awaited<ReturnType<typeof loadUserProfile>>;
}

describe('GET /api/v1/users/me', () => {
    beforeEach(() => {
        vi.resetAllMocks();
    });

    it("returns the viewer's own profile, keyed off the verified token", async () => {
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-brad' });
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
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-new' });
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
