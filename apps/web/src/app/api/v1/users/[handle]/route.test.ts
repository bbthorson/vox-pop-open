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
vi.mock('shared/types/api', () => ({
  PublicProfileDtoSchema: { parse: (v: unknown) => v },
  ActorViewSchema: { parse: (v: unknown) => v },
}));

import { userService } from '@/services/users';
import { GET } from './route';

describe('GET /api/v1/users/:handle', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 404 when user not found', async () => {
    vi.mocked(userService.getUserData).mockResolvedValue(null);
    const req = new NextRequest('http://localhost/api/v1/users/nobody');
    const res = await GET(req, { params: Promise.resolve({ handle: 'nobody' }) });
    expect(res.status).toBe(404);
  });

  it('returns user profile', async () => {
    vi.mocked(userService.getUserData).mockResolvedValue({ uid: 'u1', handle: 'brad', displayName: 'Brad' } as never);
    const req = new NextRequest('http://localhost/api/v1/users/brad');
    const res = await GET(req, { params: Promise.resolve({ handle: 'brad' }) });
    expect(res.status).toBe(200);
  });
});
