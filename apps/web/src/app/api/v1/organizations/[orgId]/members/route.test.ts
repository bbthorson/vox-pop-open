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
    getMembers: vi.fn(),
    addMember: vi.fn(),
  },
}));

import { getAuthenticatedUid } from '@/lib/api/auth-helper';
import { organizationService } from '@/services/organizations';
import { GET, POST } from './route';

describe('GET /api/v1/organizations/:orgId/members', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 403 when not a member', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(organizationService.assertOrgRole).mockRejectedValue(new ForbiddenError());
    const req = createTestRequest('/api/v1/organizations/org-1/members');
    const res = await GET(req, createParams({ orgId: 'org-1' }));
    expect(res.status).toBe(403);
  });

  it('returns members list', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(organizationService.assertOrgRole).mockResolvedValue(undefined as any);
    vi.mocked(organizationService.getMembers).mockResolvedValue([{ uid: 'user-1', role: 'owner' }] as never);
    const req = createTestRequest('/api/v1/organizations/org-1/members');
    const res = await GET(req, createParams({ orgId: 'org-1' }));
    const { status, data } = await parseResponse(res);
    expect(status).toBe(200);
    expect(data).toMatchObject({ success: true });
  });
});

describe('POST /api/v1/organizations/:orgId/members', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 403 when not admin', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(organizationService.assertOrgRole).mockRejectedValue(new ForbiddenError());
    const req = createTestRequest('/api/v1/organizations/org-1/members', {
      method: 'POST', body: { userId: 'user-2', role: 'member' },
    });
    const res = await POST(req, createParams({ orgId: 'org-1' }));
    expect(res.status).toBe(403);
  });

  it('returns 400 for invalid body', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(organizationService.assertOrgRole).mockResolvedValue(undefined as any);
    const req = createTestRequest('/api/v1/organizations/org-1/members', {
      method: 'POST', body: { userId: '', role: 'superadmin' },
    });
    const res = await POST(req, createParams({ orgId: 'org-1' }));
    expect(res.status).toBe(400);
  });

  it('adds member successfully', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(organizationService.assertOrgRole).mockResolvedValue(undefined as any);
    vi.mocked(organizationService.addMember).mockResolvedValue({ uid: 'user-2', role: 'member' } as never);
    const req = createTestRequest('/api/v1/organizations/org-1/members', {
      method: 'POST', body: { userId: 'user-2', role: 'member' },
    });
    const res = await POST(req, createParams({ orgId: 'org-1' }));
    const { status, data } = await parseResponse(res);
    expect(status).toBe(200);
    expect(data).toMatchObject({ success: true });
  });
});
