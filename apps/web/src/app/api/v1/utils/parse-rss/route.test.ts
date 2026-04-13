import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createTestRequest, MOCK_RATE_LIMITS } from '@/test/api-helpers';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/api/rate-limit', () => ({
  rateLimit: vi.fn().mockResolvedValue(null),
  RATE_LIMITS: MOCK_RATE_LIMITS,
}));
vi.mock('@/lib/logger', () => ({ default: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() }, correlationId: () => 'test-req-id' }));
vi.mock('@/services/rss', () => ({
  rssService: { parseFeed: vi.fn() },
}));

import { rssService } from '@/services/rss';
import { POST } from './route';

describe('POST /api/v1/utils/parse-rss', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 400 for invalid URL', async () => {
    const req = createTestRequest('/api/v1/utils/parse-rss', {
      method: 'POST', body: { url: 'not-a-url' },
    });
    const res = await (POST as any)(req);
    expect(res.status).toBe(400);
  });

  it('parses RSS feed successfully', async () => {
    vi.mocked(rssService.parseFeed).mockResolvedValue({ title: 'My Feed', description: 'A feed', image: null, link: 'https://example.com' } as never);
    const req = createTestRequest('/api/v1/utils/parse-rss', {
      method: 'POST', body: { url: 'https://example.com/feed.xml' },
    });
    const res = await (POST as any)(req);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data).toMatchObject({ status: 'success' });
  });
});
