import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Tests for `POST /api/v1/users/switch-org` + `POST /api/v1/users/badges/read`.
 *
 * ## What Wave 4 changed here
 *
 * switch-org used to end in `setCustomUserClaims`, and these tests asserted the
 * exact claim object it wrote. That call is gone — nothing ever read the claim
 * (see the handler's note), so what the endpoint observably does is verify
 * membership and report the org map. The assertions moved to that, and the
 * `setCustomUserClaims` spy is kept for one purpose: proving the write does not
 * happen, which is the part a future reader would otherwise have to take on
 * trust.
 *
 * `organizationService` moved onto `lib/ports/bindings.js` with the rest of
 * Wave 4, so the mock is a **spread** of that module rather than a replacement.
 * A wholesale replacement takes out every other binding `app.ts`'s routers read
 * — including `createRefreshToken`, which `lib/identity/adapters.ts` reads at
 * import time, so the failure is a module-load error rather than a test one.
 */

const setCustomUserClaims = vi.fn();
const getUserAuth = vi.fn();
const resetBadgeCounter = vi.fn();

vi.mock('../../../lib/ports/bindings.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/ports/bindings.js')>()),
    organizationService: {
        getMemberRole: vi.fn(),
        getUserOrganizations: vi.fn(),
    },
    // Mocked at the binding, not at a document write. The badge reset used to
    // be asserted as a Firestore `update({ newReplierCount: 0, … })`, which
    // pinned this route's test to one backend's field names — and those field
    // names are the adapter's business, tested against a real database in
    // `postgres/user-badge-counters.test.ts`. What is this route's business is
    // *which counter it asks to reset*, which is what these now assert.
    resetBadgeCounter,
}));

vi.mock('../../../lib/auth/session-verifier.js', () => ({
    sessionVerifier: { verifyToken: vi.fn() },
}));


process.env.LOG_LEVEL = 'silent';

const { app } = await import('../../../app.js');
const { organizationService } = await import('../../../lib/ports/bindings.js');
const { sessionVerifier } = await import('../../../lib/auth/session-verifier.js');

const bearerPost = (path: string, body: unknown) =>
    app().request(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer ok' },
        body: JSON.stringify(body),
    });

describe('POST /api/v1/users/switch-org', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        setCustomUserClaims.mockReset();
        getUserAuth.mockReset();
        resetBadgeCounter.mockResolvedValue(undefined);
    });

    it('401s without auth', async () => {
        const res = await app().request('/api/v1/users/switch-org', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ orgId: 'org-1' }),
        });
        expect(res.status).toBe(401);
    });

    it('400s when orgId is missing from body', async () => {
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-1', audience: 'creator' });
        const res = await bearerPost('/api/v1/users/switch-org', {});
        expect(res.status).toBe(400);
    });

    it('403s when viewer is not a member of the target org', async () => {
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-out', audience: 'creator' });
        vi.mocked(organizationService.getMemberRole).mockResolvedValue(null);

        const res = await bearerPost('/api/v1/users/switch-org', { orgId: 'org-no' });

        expect(res.status).toBe(403);
        expect(setCustomUserClaims).not.toHaveBeenCalled();
    });

    it('verifies membership and reports the full org map', async () => {
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-in', audience: 'creator' });
        vi.mocked(organizationService.getMemberRole).mockResolvedValue('admin');
        vi.mocked(organizationService.getUserOrganizations).mockResolvedValue([
            { record: { id: 'org-a' }, currentUserRole: 'admin' },
            { record: { id: 'org-b' }, currentUserRole: 'member' },
            // Ignored: no currentUserRole.
            { record: { id: 'org-c' } },
        ] as unknown as Awaited<ReturnType<typeof organizationService.getUserOrganizations>>);

        const res = await bearerPost('/api/v1/users/switch-org', { orgId: 'org-a' });

        expect(res.status).toBe(200);
        // The claim write is gone, not merely unasserted. Nothing read it.
        expect(setCustomUserClaims).not.toHaveBeenCalled();
        const body = await res.json();
        expect(body).toEqual({
            success: true,
            data: { currentOrg: 'org-a', orgs: { 'org-a': 'admin', 'org-b': 'member' } },
        });
    });

    it('switches to personal (orgId=null) without membership check', async () => {
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-solo', audience: 'creator' });
        vi.mocked(organizationService.getUserOrganizations).mockResolvedValue([]);

        const res = await bearerPost('/api/v1/users/switch-org', { orgId: null });

        expect(res.status).toBe(200);
        expect(organizationService.getMemberRole).not.toHaveBeenCalled();
        expect(setCustomUserClaims).not.toHaveBeenCalled();
        expect(await res.json()).toEqual({
            success: true,
            data: { currentOrg: null, orgs: {} },
        });
    });
});

describe('POST /api/v1/users/badges/read', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        // `resetAllMocks` clears the implementation too, and the handler awaits
        // this — a bare `vi.fn()` returns undefined and the await throws.
        resetBadgeCounter.mockResolvedValue(undefined);
    });

    it('401s without auth', async () => {
        const res = await app().request('/api/v1/users/badges/read', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ type: 'new_replier' }),
        });
        expect(res.status).toBe(401);
    });

    it('400s on invalid type', async () => {
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-1', audience: 'creator' });
        const res = await bearerPost('/api/v1/users/badges/read', { type: 'invalid' });
        expect(res.status).toBe(400);
    });

    it('resets new_replier counter', async () => {
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-1', audience: 'creator' });
        const res = await bearerPost('/api/v1/users/badges/read', { type: 'new_replier' });

        expect(res.status).toBe(200);
        expect(resetBadgeCounter).toHaveBeenCalledWith('u-1', 'new_replier');
    });

    it('resets unread_reply counter', async () => {
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'u-2', audience: 'creator' });
        const res = await bearerPost('/api/v1/users/badges/read', { type: 'unread_reply' });

        expect(res.status).toBe(200);
        // The uid comes from the verified session, never from the body — the
        // same property the object-key derivation carries in users-avatar.ts.
        expect(resetBadgeCounter).toHaveBeenCalledWith('u-2', 'unread_reply');
    });
});
