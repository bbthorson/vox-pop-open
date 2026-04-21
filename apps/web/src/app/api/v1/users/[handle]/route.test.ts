import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { MOCK_RATE_LIMITS } from '@/test/api-helpers';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/api/rate-limit', () => ({
  rateLimit: vi.fn().mockResolvedValue(null),
  RATE_LIMITS: MOCK_RATE_LIMITS,
}));
vi.mock('@/lib/api/auth-helper', () => ({
  getAuthenticatedUid: vi.fn(),
}));
vi.mock('@/lib/logger', () => ({ default: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() }, correlationId: () => 'test-req-id' }));
vi.mock('@/services/users', () => ({
  userService: { getUserData: vi.fn() },
}));

import { userService } from '@/services/users';
import { getAuthenticatedUid } from '@/lib/api/auth-helper';
import { GET } from './route';

// Full ProfileView-shaped fixture with PII + admin fields populated so
// the projection has something to strip. The route casts through the
// service's declared `ProfileView | null` return, so `as never` keeps
// test ergonomics loose.
const makeUser = (overrides: Record<string, unknown> = {}) => ({
    id: 'target-uid',
    handle: 'alice',
    displayName: 'Alice',
    avatarUrl: 'https://example.com/a.jpg',
    bio: 'hi',
    stats: { followers: 10, following: 5, prompts: 3 },
    isVerified: false,
    // PII / admin fields that must never reach a non-self response.
    email: 'alice@example.com',
    phoneNumber: '+15555550100',
    lastSeenAt: new Date('2026-04-01'),
    unreadReplyCount: 7,
    newReplierCount: 2,
    settings: { notifications: true, theme: 'dark' },
    blockedUsers: ['bad-actor'],
    reportCount: 0,
    isBanned: false,
    ...overrides,
});

const req = () => new NextRequest('http://localhost:3000/api/v1/users/alice');
const params = () => ({ params: Promise.resolve({ handle: 'alice' }) });

describe('GET /api/v1/users/[handle]', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('returns 404 when the user does not exist', async () => {
        vi.mocked(getAuthenticatedUid).mockResolvedValue(null);
        vi.mocked(userService.getUserData).mockResolvedValue(null);

        const res = await GET(req(), params());
        expect(res.status).toBe(404);
        const body = await res.json();
        expect(body).toEqual({ success: false, error: 'User not found' });
    });

    it('returns the public projection for an anonymous viewer', async () => {
        vi.mocked(getAuthenticatedUid).mockResolvedValue(null);
        vi.mocked(userService.getUserData).mockResolvedValue(makeUser() as never);

        const res = await GET(req(), params());
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.success).toBe(true);
        // Public basic fields preserved
        expect(body.data.id).toBe('target-uid');
        expect(body.data.handle).toBe('alice');
        expect(body.data.displayName).toBe('Alice');
        expect(body.data.stats).toEqual({ followers: 10, following: 5, prompts: 3 });
        // PII stripped
        expect(body.data.email).toBeUndefined();
        expect(body.data.phoneNumber).toBeUndefined();
        expect(body.data.lastSeenAt).toBeUndefined();
        expect(body.data.unreadReplyCount).toBeUndefined();
        expect(body.data.newReplierCount).toBeUndefined();
        expect(body.data.settings).toBeUndefined();
        // Admin fields stripped
        expect(body.data.blockedUsers).toBeUndefined();
        expect(body.data.reportCount).toBeUndefined();
        expect(body.data.isBanned).toBeUndefined();
    });

    it('returns the public projection for a non-self authenticated viewer', async () => {
        vi.mocked(getAuthenticatedUid).mockResolvedValue('other-uid');
        vi.mocked(userService.getUserData).mockResolvedValue(makeUser() as never);

        const res = await GET(req(), params());
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.data.email).toBeUndefined();
        expect(body.data.phoneNumber).toBeUndefined();
    });

    it('returns the full profile (including PII + settings) when viewer IS the target', async () => {
        vi.mocked(getAuthenticatedUid).mockResolvedValue('target-uid');
        vi.mocked(userService.getUserData).mockResolvedValue(makeUser() as never);

        const res = await GET(req(), params());
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.data.email).toBe('alice@example.com');
        expect(body.data.phoneNumber).toBe('+15555550100');
        expect(body.data.settings).toEqual({ notifications: true, theme: 'dark' });
        // Even for self, admin-tier fields from the widest schema are NOT
        // stripped by the route — the hydration layer's parse governs
        // what arrives here. Keeping this assertion open (no `.toBe` on
        // blockedUsers) keeps the test focused on PII/self behavior.
    });
});
