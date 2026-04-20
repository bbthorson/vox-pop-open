import { vi, describe, it, expect, beforeEach } from 'vitest';

vi.mock('server-only', () => ({}));

const mockGetAll = vi.fn();
const mockDoc = vi.fn((uid: string) => ({ __uid: uid }));
const mockCollection = vi.fn(() => ({ doc: mockDoc }));

vi.mock('@/lib/firebase/admin', () => ({
    getAdminDb: () => ({
        collection: mockCollection,
        getAll: mockGetAll,
    }),
    getAdminAuth: () => ({
        getUsers: vi.fn().mockResolvedValue({ users: [] }),
    }),
}));

import { firebaseUserDependencies } from './users-dependencies';

/**
 * Build a fake DocumentSnapshot that looks like the admin-SDK shape the
 * dep code reads (`doc.exists`, `doc.id`, `doc.data()`).
 */
function makeDocSnapshot(id: string, data: Record<string, unknown> | null) {
    return {
        exists: data !== null,
        id,
        data: () => data,
    };
}

describe('firebaseUserDependencies.getProfilesByIds', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('returns only ProfileViewBasic fields even when the Firestore doc carries PII and admin fields', async () => {
        // Firestore user doc carrying the full admin/self shape — exactly the
        // shape that leaked prior to the narrowing fix.
        const leakyDoc = {
            handle: 'alice',
            displayName: 'Alice',
            avatarUrl: 'https://example.com/a.jpg',
            bio: 'hi',
            stats: { followers: 10, following: 5, prompts: 3 },
            badges: ['early'],
            isVerified: true,
            createdAt: new Date('2026-01-01'),
            // PII — must NOT appear on the returned profile.
            email: 'alice@example.com',
            phoneNumber: '+15555550100',
            lastSeenAt: new Date('2026-04-19'),
            lastActiveAt: new Date('2026-04-19'),
            unreadReplyCount: 7,
            newReplierCount: 2,
            settings: { notifications: true, theme: 'dark' },
            // Admin — must NOT appear on the returned profile.
            blockedUsers: ['bad-actor'],
            followers: ['f1', 'f2'],
            following: ['g1'],
            reportCount: 3,
            isBanned: false,
        };
        mockGetAll.mockResolvedValueOnce([makeDocSnapshot('u1', leakyDoc)]);

        const [profile] = await firebaseUserDependencies.getProfilesByIds(['u1']);

        // Basic fields preserved.
        expect(profile.id).toBe('u1');
        expect(profile.handle).toBe('alice');
        expect(profile.displayName).toBe('Alice');
        expect(profile.avatarUrl).toBe('https://example.com/a.jpg');
        expect(profile.bio).toBe('hi');
        expect(profile.stats).toEqual({ followers: 10, following: 5, prompts: 3 });
        expect(profile.badges).toEqual(['early']);
        expect(profile.isVerified).toBe(true);

        // PII stripped.
        expect(profile.email).toBeUndefined();
        expect(profile.phoneNumber).toBeUndefined();
        expect(profile.lastSeenAt).toBeUndefined();
        expect(profile.lastActiveAt).toBeUndefined();
        expect(profile.unreadReplyCount).toBeUndefined();
        expect(profile.newReplierCount).toBeUndefined();
        expect(profile.settings).toBeUndefined();

        // Admin fields stripped.
        expect(profile.blockedUsers).toBeUndefined();
        expect(profile.followers).toBeUndefined();
        expect(profile.following).toBeUndefined();
        expect(profile.reportCount).toBeUndefined();
        expect(profile.isBanned).toBeUndefined();
    });

    it('deduplicates input UIDs before issuing the batch fetch', async () => {
        mockGetAll.mockResolvedValueOnce([
            makeDocSnapshot('u1', { handle: 'alice', stats: { followers: 0, following: 0, prompts: 0 } }),
            makeDocSnapshot('u2', { handle: 'bob', stats: { followers: 0, following: 0, prompts: 0 } }),
        ]);

        await firebaseUserDependencies.getProfilesByIds(['u1', 'u2', 'u1']);

        // One batched getAll with two unique refs (u1, u2), not three.
        expect(mockGetAll).toHaveBeenCalledTimes(1);
        const refs = mockGetAll.mock.calls[0];
        expect(refs).toHaveLength(2);
    });

    it('skips non-existent documents', async () => {
        mockGetAll.mockResolvedValueOnce([
            makeDocSnapshot('u1', { handle: 'alice', stats: { followers: 0, following: 0, prompts: 0 } }),
            makeDocSnapshot('u2', null),
        ]);

        const profiles = await firebaseUserDependencies.getProfilesByIds(['u1', 'u2']);

        expect(profiles).toHaveLength(1);
        expect(profiles[0].id).toBe('u1');
    });

    it('returns empty array when given empty input', async () => {
        const result = await firebaseUserDependencies.getProfilesByIds([]);
        expect(result).toEqual([]);
        expect(mockGetAll).not.toHaveBeenCalled();
    });
});
