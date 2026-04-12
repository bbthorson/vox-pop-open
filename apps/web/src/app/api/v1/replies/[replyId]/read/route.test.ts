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

const mockUpdate = vi.fn();
vi.mock('@/lib/firebase/admin', () => {
    const mockDb = {
        collection: vi.fn(() => ({
            doc: vi.fn(() => ({
                update: mockUpdate,
            }))
        })),
    };
    return { getAdminDb: () => mockDb };
});

describe('POST /api/v1/replies/[replyId]/read', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('returns 401 if unauthorized', async () => {
        vi.mocked(getAuthenticatedUid).mockResolvedValue(null);

        const req = new NextRequest('http://localhost/api/v1/replies/r123/read', { method: 'POST' });

        const res = await POST(req, { params: Promise.resolve({ replyId: 'r123' }) });
        expect(res.status).toBe(401);
    });

    it('updates readBy and returns 200 on success', async () => {
        vi.mocked(getAuthenticatedUid).mockResolvedValue('user123');
        mockUpdate.mockResolvedValueOnce(undefined);

        const req = new NextRequest('http://localhost/api/v1/replies/r123/read', { method: 'POST' });

        const res = await POST(req, { params: Promise.resolve({ replyId: 'r123' }) });
        expect(res.status).toBe(200);

        const data = await res.json();
        expect(data.success).toBe(true);
        expect(getAdminDb().collection).toHaveBeenCalledWith('replies');
        expect(mockUpdate).toHaveBeenCalledWith(
            expect.objectContaining({ readBy: expect.any(Object) })
        );
    });
});
