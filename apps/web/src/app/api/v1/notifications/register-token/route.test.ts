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

const mockSet = vi.fn();
vi.mock('@/lib/firebase/admin', () => {
    const mockDb = {
        collection: vi.fn(() => ({
            doc: vi.fn(() => ({
                collection: vi.fn(() => ({
                    doc: vi.fn(() => ({
                        set: mockSet,
                    }))
                }))
            }))
        }))
    };
    return { getAdminDb: () => mockDb };
});

describe('POST /api/v1/notifications/register-token', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('returns 401 if unauthorized', async () => {
        vi.mocked(getAuthenticatedUid).mockResolvedValue(null);

        const req = new NextRequest('http://localhost/api/v1/notifications/register-token', {
            method: 'POST',
            body: JSON.stringify({ token: 'abc' }),
        });

        const res = await POST(req, { params: Promise.resolve({}) });
        expect(res.status).toBe(401);
    });

    it('returns 400 if token is missing or invalid', async () => {
        vi.mocked(getAuthenticatedUid).mockResolvedValue('user123');

        const req = new NextRequest('http://localhost/api/v1/notifications/register-token', {
            method: 'POST',
            body: JSON.stringify({ wrongField: 'abc' }),
        });

        const res = await POST(req, { params: Promise.resolve({}) });
        expect(res.status).toBe(400);
    });

    it('saves token and returns 200 on success', async () => {
        vi.mocked(getAuthenticatedUid).mockResolvedValue('user123');
        mockSet.mockResolvedValueOnce(undefined);

        const req = new NextRequest('http://localhost/api/v1/notifications/register-token', {
            method: 'POST',
            body: JSON.stringify({ token: 'test-token' }),
        });

        const res = await POST(req, { params: Promise.resolve({}) });
        expect(res.status).toBe(200);
        const data = await res.json();
        expect(data.success).toBe(true);

        // Verify it called firestore correctly
        expect(getAdminDb().collection).toHaveBeenCalledWith('users');
        expect(mockSet).toHaveBeenCalledWith(
            expect.objectContaining({ tokens: expect.any(Object) }),
            { merge: true }
        );
    });
});
