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
vi.mock('@/services/organizations', () => ({
  organizationService: { getOrganizationBySlug: vi.fn() },
}));

import { organizationService } from '@/services/organizations';
import { getAuthenticatedUid } from '@/lib/api/auth-helper';
import { GET } from './route';

describe('GET /api/v1/organizations/slug/:slug', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 404 when slug does not resolve', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue(null);
    vi.mocked(organizationService.getOrganizationBySlug).mockResolvedValue(null);
    const req = new NextRequest('http://localhost/api/v1/organizations/slug/nobody');
    const res = await GET(req, { params: Promise.resolve({ slug: 'nobody' }) });
    expect(res.status).toBe(404);
  });

  it('returns the org view on hit', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue(null);
    vi.mocked(organizationService.getOrganizationBySlug).mockResolvedValue({ record: { id: 'org-1', slug: 'acme' } } as never);
    const req = new NextRequest('http://localhost/api/v1/organizations/slug/acme');
    const res = await GET(req, { params: Promise.resolve({ slug: 'acme' }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.record.slug).toBe('acme');
  });
});
