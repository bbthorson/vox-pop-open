import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ValidationError } from 'shared/errors';

/**
 * Tests for the relationships `/people/*` routes (notes + merge + merge-map).
 *
 * All routes are auth-required. We mock the service (so no Firestore) and the
 * session-verifier (so a `Bearer` header resolves to a fixed uid), mirroring
 * the apps/core-api people.test.ts harness.
 */

vi.mock('../../outbound/firebase/core-services.js', () => ({
    personEnrichmentsService: {
        getNotes: vi.fn(),
        setNotes: vi.fn(),
        merge: vi.fn(),
        getMergeMap: vi.fn(),
    },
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
const { personEnrichmentsService } = await import('../../outbound/firebase/core-services.js');
const { sessionVerifier } = await import('../../../lib/auth/session-verifier.js');

const authed = (body?: unknown): RequestInit => ({
    method: body === undefined ? 'GET' : 'POST',
    headers: {
        Authorization: 'Bearer tok',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});

describe('relationships /people routes', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({ uid: 'viewer-1' });
    });

    it('401s without a bearer token', async () => {
        const res = await app().request('/people/t-1/notes');
        expect(res.status).toBe(401);
    });

    it('GET /:targetUid/notes returns the viewer notes/tags', async () => {
        vi.mocked(personEnrichmentsService.getNotes).mockResolvedValue({ notes: 'hi', tags: ['vip'] });
        const res = await app().request('/people/t-1/notes', authed());
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body).toEqual({ success: true, data: { notes: 'hi', tags: ['vip'] } });
        expect(personEnrichmentsService.getNotes).toHaveBeenCalledWith('viewer-1', 't-1');
    });

    it('POST /:targetUid/notes rejects an invalid body', async () => {
        const res = await app().request('/people/t-1/notes', authed({ tags: 'not-an-array' }));
        expect(res.status).toBe(400);
        expect(personEnrichmentsService.setNotes).not.toHaveBeenCalled();
    });

    it('POST /:targetUid/notes merge-writes valid notes/tags', async () => {
        vi.mocked(personEnrichmentsService.setNotes).mockResolvedValue();
        const res = await app().request('/people/t-1/notes', authed({ notes: 'note', tags: ['a'] }));
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ success: true, data: null });
        expect(personEnrichmentsService.setNotes).toHaveBeenCalledWith('viewer-1', 't-1', {
            notes: 'note',
            tags: ['a'],
        });
    });

    it('POST /:targetUid/merge records an alias', async () => {
        vi.mocked(personEnrichmentsService.merge).mockResolvedValue();
        const res = await app().request('/people/primary-1/merge', authed({ alternateUid: 'alt-2' }));
        expect(res.status).toBe(200);
        expect(personEnrichmentsService.merge).toHaveBeenCalledWith('viewer-1', 'primary-1', 'alt-2');
    });

    it('POST /:targetUid/merge surfaces a self-merge ValidationError as 400', async () => {
        vi.mocked(personEnrichmentsService.merge).mockRejectedValue(
            new ValidationError('Cannot merge a person into themselves'),
        );
        const res = await app().request('/people/primary-1/merge', authed({ alternateUid: 'primary-1' }));
        expect(res.status).toBe(400);
        const body = await res.json();
        expect(body.success).toBe(false);
    });

    it('GET /merge-map returns the viewer merge map', async () => {
        vi.mocked(personEnrichmentsService.getMergeMap).mockResolvedValue({ 'p-1': ['uid:alt-2'] });
        const res = await app().request('/people/merge-map', authed());
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ success: true, data: { 'p-1': ['uid:alt-2'] } });
    });
});
