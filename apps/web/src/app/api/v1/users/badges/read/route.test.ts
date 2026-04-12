import { vi, describe, it, expect, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { POST } from './route';
import { getAuthenticatedUid } from '@/lib/api/auth-helper';
import { getAdminDb } from '@/lib/firebase/admin';

vi.mock('@/lib/api/auth-helper', () => ({
    getAuthenticatedUid: vi.fn(),
}));

vi.mock('@/lib/api/security', () => ({
    verifyOrigin: vi.fn().mockReturnValue(null),
}));

vi.mock('firebase-admin', () => ({
    firestore: {
        Timestamp: {
            now: () => ({ seconds: Math.floor(Date.now() / 1000), nanoseconds: 0 }),
        },
    },
}));

const mockUpdate = vi.fn();
vi.mock('@/lib/firebase/admin', () => {
    const mockDb = {
        collection: vi.fn(() => ({
            doc: vi.fn(() => ({
                update: mockUpdate,
            }))
        }))
    };
    return { getAdminDb: () => mockDb };
});

describe('POST /api/v1/users/badges/read', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('returns 401 if unauthorized', async () => {
        vi.mocked(getAuthenticatedUid).mockResolvedValue(null);

        const req = new NextRequest('http://localhost/api/v1/users/badges/read', {
            method: 'POST',
            body: JSON.stringify({ type: 'new_replier' }),
        });

        const res = await POST(req, { params: Promise.resolve({}) });
        expect(res.status).toBe(401);
    });

    it('returns 400 if type is invalid', async () => {
        vi.mocked(getAuthenticatedUid).mockResolvedValue('user123');

        const req = new NextRequest('http://localhost/api/v1/users/badges/read', {
            method: 'POST',
            body: JSON.stringify({ type: 'invalid_type' }),
        });

        const res = await POST(req, { params: Promise.resolve({}) });
        expect(res.status).toBe(400);
    });

    it('resets new replier count and returns 200 on success', async () => {
        vi.mocked(getAuthenticatedUid).mockResolvedValue('user123');
        mockUpdate.mockResolvedValueOnce(undefined);

        const req = new NextRequest('http://localhost/api/v1/users/badges/read', {
            method: 'POST',
            body: JSON.stringify({ type: 'new_replier' }),
        });

        const res = await POST(req, { params: Promise.resolve({}) });
        expect(res.status).toBe(200);
        const data = await res.json();
        expect(data.success).toBe(true);

        expect(getAdminDb().collection).toHaveBeenCalledWith('users');
        expect(mockUpdate).toHaveBeenCalledWith(
            expect.objectContaining({ newReplierCount: 0 })
        );
    });
});
