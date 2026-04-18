import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { MOCK_RATE_LIMITS } from '@/test/api-helpers';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/api/rate-limit', () => ({
  rateLimit: vi.fn().mockResolvedValue(null),
  RATE_LIMITS: MOCK_RATE_LIMITS,
}));
vi.mock('@/lib/logger', () => ({ default: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() }, correlationId: () => 'test-req-id' }));
vi.mock('@/services/feeds', () => ({
  feedService: { getUserProfileData: vi.fn() },
}));

import { feedService } from '@/services/feeds';
import { GET } from './route';

describe('GET /api/v1/users/:handle/profile', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 404 when user does not resolve', async () => {
    vi.mocked(feedService.getUserProfileData).mockResolvedValue(null);
    const req = new NextRequest('http://localhost/api/v1/users/ghost/profile');
    const res = await GET(req, { params: Promise.resolve({ handle: 'ghost' }) });
    expect(res.status).toBe(404);
  });

  it('returns the aggregated profile payload', async () => {
    vi.mocked(feedService.getUserProfileData).mockResolvedValue({
      profileUser: { id: 'u1', handle: 'brad' },
      allPromptsWithReplies: [],
      repliers: [],
    } as never);
    const req = new NextRequest('http://localhost/api/v1/users/brad/profile');
    const res = await GET(req, { params: Promise.resolve({ handle: 'brad' }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.profileUser.handle).toBe('brad');
  });
});
