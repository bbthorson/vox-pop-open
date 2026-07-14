import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Tests for the public actor-identity reads (Stream 4 F7 G3):
 *   GET /api/v1/users/handles  — sitemap enumeration.
 *   GET /api/v1/users/:handle  — public basic profile (404 on miss).
 *
 * Also pins the route-ordering contract: `/users/handles` must resolve to the
 * literal enumeration route, NOT the `/:handle` param route.
 */

const getUserProfileByHandle = vi.fn();
const listAllHandles = vi.fn();

vi.mock('../../outbound/firebase/user-profile-read.js', () => ({
    getUserProfileByHandle: (h: string) => getUserProfileByHandle(h),
    listAllHandles: () => listAllHandles(),
}));

vi.mock('../../../lib/firebase-admin.js', () => ({
    getAdminDb: () => ({ collection: () => ({ doc: () => ({}) }) }),
    getAdmin: () => ({}),
    getAdminAuth: () => ({}),
    isUsingEmulator: () => false,
}));

process.env.LOG_LEVEL = 'silent';

const { app } = await import('../../../app.js');

describe('GET /api/v1/users/handles', () => {
    beforeEach(() => vi.resetAllMocks());

    it('returns every public handle (and does NOT hit the :handle route)', async () => {
        listAllHandles.mockResolvedValueOnce(['brad', 'alice']);

        const res = await app().request('/api/v1/users/handles');
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data).toEqual(['brad', 'alice']);
        // The literal `/handles` won — the param handler never ran.
        expect(getUserProfileByHandle).not.toHaveBeenCalled();
    });
});

describe('GET /api/v1/users/:handle', () => {
    beforeEach(() => vi.resetAllMocks());

    it('returns the PII-stripped basic profile', async () => {
        getUserProfileByHandle.mockResolvedValueOnce({
            id: 'u1',
            handle: 'brad',
            displayName: 'Brad',
            email: 'secret@example.com',
            stats: { followers: 0, following: 0, prompts: 0 },
        });

        const res = await app().request('/api/v1/users/brad');
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data.id).toBe('u1');
        expect(body.data.handle).toBe('brad');
        expect(body.data.email).toBeUndefined();
        expect(getUserProfileByHandle).toHaveBeenCalledWith('brad');
    });

    it('404s when no user matches (client maps to null)', async () => {
        getUserProfileByHandle.mockResolvedValueOnce(null);

        const res = await app().request('/api/v1/users/nobody');
        expect(res.status).toBe(404);
        const body = await res.json();
        expect(body.success).toBe(false);
    });
});
