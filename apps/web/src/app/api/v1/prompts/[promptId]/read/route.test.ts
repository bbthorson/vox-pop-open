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
const mockCommit = vi.fn();

vi.mock('@/lib/firebase/admin', () => {
    const mockDb = {
        collection: vi.fn(() => ({
            where: vi.fn(() => ({
                get: vi.fn(() => Promise.resolve({
                    empty: false,
                    docs: [{ ref: 'ref1', data: () => ({}) }]
                }))
            }))
        })),
        batch: vi.fn(() => ({
            update: mockUpdate,
            commit: mockCommit,
        }))
    };
    return { getAdminDb: () => mockDb };
});

describe('POST /api/v1/prompts/[promptId]/read', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('returns 401 if unauthorized', async () => {
        vi.mocked(getAuthenticatedUid).mockResolvedValue(null);

        const req = new NextRequest('http://localhost/api/v1/prompts/p123/read', { method: 'POST' });

        const res = await POST(req, { params: Promise.resolve({ promptId: 'p123' }) });
        expect(res.status).toBe(401);
    });

    it('batches updates and returns 200 on success', async () => {
        vi.mocked(getAuthenticatedUid).mockResolvedValue('user123');
        mockCommit.mockResolvedValueOnce(undefined);

        const req = new NextRequest('http://localhost/api/v1/prompts/p123/read', { method: 'POST' });

        const res = await POST(req, { params: Promise.resolve({ promptId: 'p123' }) });
        expect(res.status).toBe(200);

        const data = await res.json();
        expect(data.success).toBe(true);
        expect(getAdminDb().collection).toHaveBeenCalledWith('replies');
        expect(mockUpdate).toHaveBeenCalledWith(
            'ref1',
            expect.objectContaining({ readBy: expect.any(Object) })
        );
        expect(mockCommit).toHaveBeenCalled();
    });
});
