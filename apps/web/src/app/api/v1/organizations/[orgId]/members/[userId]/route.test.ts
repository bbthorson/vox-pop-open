import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createTestRequest, createParams, MOCK_RATE_LIMITS } from '@/test/api-helpers';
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
    updateMemberRole: vi.fn(),
    removeMember: vi.fn(),
  },
}));

import { getAuthenticatedUid } from '@/lib/api/auth-helper';
import { organizationService } from '@/services/organizations';
import { PATCH, DELETE } from './route';

describe('PATCH /api/v1/organizations/:orgId/members/:userId', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 403 when not admin', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(organizationService.assertOrgRole).mockRejectedValue(new ForbiddenError());
    const req = createTestRequest('/api/v1/organizations/org-1/members/user-2', {
      method: 'PATCH', body: { role: 'admin' },
    });
    const res = await PATCH(req, createParams({ orgId: 'org-1', userId: 'user-2' }));
    expect(res.status).toBe(403);
  });

  it('returns 400 for invalid role', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(organizationService.assertOrgRole).mockResolvedValue(undefined as any);
    const req = createTestRequest('/api/v1/organizations/org-1/members/user-2', {
      method: 'PATCH', body: { role: 'superadmin' },
    });
    const res = await PATCH(req, createParams({ orgId: 'org-1', userId: 'user-2' }));
    expect(res.status).toBe(400);
  });

  it('updates role successfully', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(organizationService.assertOrgRole).mockResolvedValue(undefined as any);
    vi.mocked(organizationService.updateMemberRole).mockResolvedValue(undefined as any);
    const req = createTestRequest('/api/v1/organizations/org-1/members/user-2', {
      method: 'PATCH', body: { role: 'admin' },
    });
    const res = await PATCH(req, createParams({ orgId: 'org-1', userId: 'user-2' }));
    expect(res.status).toBe(200);
  });
});

describe('DELETE /api/v1/organizations/:orgId/members/:userId', () => {
  beforeEach(() => vi.clearAllMocks());

  it('allows self-removal (leave org)', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(organizationService.assertOrgRole).mockResolvedValue(undefined as any);
    vi.mocked(organizationService.removeMember).mockResolvedValue(undefined as any);
    const req = createTestRequest('/api/v1/organizations/org-1/members/user-1', { method: 'DELETE' });
    const res = await DELETE(req, createParams({ orgId: 'org-1', userId: 'user-1' }));
    expect(res.status).toBe(200);
    expect(organizationService.removeMember).toHaveBeenCalledWith('org-1', 'user-1');
  });

  it('returns 403 when non-admin tries to remove others', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(organizationService.assertOrgRole).mockRejectedValue(new ForbiddenError());
    const req = createTestRequest('/api/v1/organizations/org-1/members/user-2', { method: 'DELETE' });
    const res = await DELETE(req, createParams({ orgId: 'org-1', userId: 'user-2' }));
    expect(res.status).toBe(403);
  });
});
