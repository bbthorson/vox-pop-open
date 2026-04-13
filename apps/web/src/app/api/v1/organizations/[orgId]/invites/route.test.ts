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
    createInvite: vi.fn(),
  },
}));
vi.mock('@/services/hydration', () => ({
  hydrationService: {
    hydrateInvite: vi.fn(),
  },
}));

import { getAuthenticatedUid } from '@/lib/api/auth-helper';
import { organizationService } from '@/services/organizations';
import { hydrationService } from '@/services/hydration';
import { POST } from './route';

describe('POST /api/v1/organizations/:orgId/invites', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 403 when not admin', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(organizationService.assertOrgRole).mockRejectedValue(new ForbiddenError());
    const req = createTestRequest('/api/v1/organizations/org-1/invites', {
      method: 'POST', body: { email: 'test@example.com', role: 'member' },
    });
    const res = await POST(req, createParams({ orgId: 'org-1' }));
    expect(res.status).toBe(403);
  });

  it('returns 400 for invalid email', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(organizationService.assertOrgRole).mockResolvedValue(undefined as any);
    const req = createTestRequest('/api/v1/organizations/org-1/invites', {
      method: 'POST', body: { email: 'not-email', role: 'member' },
    });
    const res = await POST(req, createParams({ orgId: 'org-1' }));
    expect(res.status).toBe(400);
  });

  it('creates invite successfully', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(organizationService.assertOrgRole).mockResolvedValue(undefined as any);
    const inviteRecord = { id: 'inv-1', email: 'test@example.com', role: 'member' };
    vi.mocked(organizationService.createInvite).mockResolvedValue(inviteRecord as never);
    vi.mocked(hydrationService.hydrateInvite).mockResolvedValue(inviteRecord as never);

    const req = createTestRequest('/api/v1/organizations/org-1/invites', {
      method: 'POST', body: { email: 'test@example.com', role: 'member' },
    });
    const res = await POST(req, createParams({ orgId: 'org-1' }));
    const { status, data } = await parseResponse(res);
    expect(status).toBe(200);
    expect(data).toMatchObject({ success: true });
  });
});
