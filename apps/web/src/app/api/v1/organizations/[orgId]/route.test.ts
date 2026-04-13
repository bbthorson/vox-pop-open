import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createTestRequest, createParams, parseResponse, MOCK_RATE_LIMITS } from '@/test/api-helpers';
import { ForbiddenError } from 'shared/errors';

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
vi.mock('@/services/organizations', () => ({
  organizationService: {
    assertOrgRole: vi.fn(),
    getOrganization: vi.fn(),
    getOrganizationBySlug: vi.fn(),
    updateOrganization: vi.fn(),
  },
}));

import { getAuthenticatedUid } from '@/lib/api/auth-helper';
import { organizationService } from '@/services/organizations';
import { GET, PATCH } from './route';

describe('GET /api/v1/organizations/:orgId', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 401 when unauthenticated', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue(null as any);
    const req = createTestRequest('/api/v1/organizations/org-1');
    const res = await GET(req, createParams({ orgId: 'org-1' }));
    expect(res.status).toBe(401);
  });

  it('returns 403 when user is not a member', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(organizationService.assertOrgRole).mockRejectedValue(new ForbiddenError());
    const req = createTestRequest('/api/v1/organizations/org-1');
    const res = await GET(req, createParams({ orgId: 'org-1' }));
    expect(res.status).toBe(403);
  });

  it('returns 404 when org not found', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(organizationService.assertOrgRole).mockResolvedValue(undefined as any);
    vi.mocked(organizationService.getOrganization).mockResolvedValue(null as any);
    const req = createTestRequest('/api/v1/organizations/org-1');
    const res = await GET(req, createParams({ orgId: 'org-1' }));
    expect(res.status).toBe(404);
  });

  it('returns org details for members', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(organizationService.assertOrgRole).mockResolvedValue(undefined as any);
    vi.mocked(organizationService.getOrganization).mockResolvedValue({ id: 'org-1', name: 'Test' } as never);
    const req = createTestRequest('/api/v1/organizations/org-1');
    const res = await GET(req, createParams({ orgId: 'org-1' }));
    const { status, data } = await parseResponse(res);
    expect(status).toBe(200);
    expect(data).toMatchObject({ success: true });
  });
});

describe('PATCH /api/v1/organizations/:orgId', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 403 when user is not admin', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(organizationService.assertOrgRole).mockRejectedValue(new ForbiddenError());
    const req = createTestRequest('/api/v1/organizations/org-1', { method: 'PATCH', body: { name: 'New Name' } });
    const res = await PATCH(req, createParams({ orgId: 'org-1' }));
    expect(res.status).toBe(403);
  });

  it('returns 409 when slug is taken', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(organizationService.assertOrgRole).mockResolvedValue(undefined as any);
    vi.mocked(organizationService.getOrganizationBySlug).mockResolvedValue({ record: { id: 'other-org' } } as never);
    const req = createTestRequest('/api/v1/organizations/org-1', { method: 'PATCH', body: { slug: 'taken' } });
    const res = await PATCH(req, createParams({ orgId: 'org-1' }));
    expect(res.status).toBe(409);
  });

  it('updates org successfully', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(organizationService.assertOrgRole).mockResolvedValue(undefined as any);
    vi.mocked(organizationService.updateOrganization).mockResolvedValue({ id: 'org-1', name: 'Updated' } as never);
    const req = createTestRequest('/api/v1/organizations/org-1', { method: 'PATCH', body: { name: 'Updated' } });
    const res = await PATCH(req, createParams({ orgId: 'org-1' }));
    const { status, data } = await parseResponse(res);
    expect(status).toBe(200);
    expect(data).toMatchObject({ success: true });
  });
});
