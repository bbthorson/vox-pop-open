import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createTestRequest, createParams, MOCK_RATE_LIMITS } from '@/test/api-helpers';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/api/rate-limit', () => ({
  rateLimit: vi.fn(),
  RATE_LIMITS: MOCK_RATE_LIMITS,
}));
vi.mock('@/lib/api/auth-helper', () => ({
  getAuthenticatedUid: vi.fn(),
}));
vi.mock('@/lib/api/security', () => ({
  verifyOrigin: vi.fn(() => null),
}));
vi.mock('@/lib/logger', () => ({ default: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() }, correlationId: () => 'test-req-id' }));
vi.mock('@/services/feeds', () => ({
  feedService: { getPersonReplies: vi.fn() },
}));

import { getAuthenticatedUid } from '@/lib/api/auth-helper';
import { feedService } from '@/services/feeds';
import { GET } from './route';

describe('GET /api/v1/people/:handle/replies', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 401 when unauthenticated', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue(null);
    const req = createTestRequest('/api/v1/people/brad/replies');
    const res = await GET(req, createParams({ handle: 'brad' }));
    expect(res.status).toBe(401);
  });

  it('returns replies for a person', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(feedService.getPersonReplies).mockResolvedValue({ replies: [], promptTitles: [] } as never);
    const req = createTestRequest('/api/v1/people/brad/replies');
    const res = await GET(req, createParams({ handle: 'brad' }));
    expect(res.status).toBe(200);
  });
});
