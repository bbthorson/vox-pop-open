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
  feedService: { getOrgProfileData: vi.fn() },
}));

import { feedService } from '@/services/feeds';
import { GET } from './route';

describe('GET /api/v1/organizations/slug/:slug/profile', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 404 when slug does not resolve', async () => {
    vi.mocked(feedService.getOrgProfileData).mockResolvedValue(null);
    const req = new NextRequest('http://localhost/api/v1/organizations/slug/nobody/profile');
    const res = await GET(req, { params: Promise.resolve({ slug: 'nobody' }) });
    expect(res.status).toBe(404);
  });

  it('returns the aggregated org payload', async () => {
    vi.mocked(feedService.getOrgProfileData).mockResolvedValue({
      org: { record: { id: 'org-1', slug: 'acme' } },
      prompts: [],
      rssSummary: null,
    } as never);
    const req = new NextRequest('http://localhost/api/v1/organizations/slug/acme/profile');
    const res = await GET(req, { params: Promise.resolve({ slug: 'acme' }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.org.record.slug).toBe('acme');
  });
});
