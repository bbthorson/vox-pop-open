import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createTestRequest, createParams, parseResponse, MOCK_RATE_LIMITS } from '@/test/api-helpers';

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
    acceptInvite: vi.fn(),
  },
}));

import { getAuthenticatedUid } from '@/lib/api/auth-helper';
import { organizationService } from '@/services/organizations';
import { POST } from './route';

describe('POST /api/v1/organizations/:orgId/invites/:inviteId', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 401 when unauthenticated', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue(null);
    const req = createTestRequest('/api/v1/organizations/org-1/invites/inv-1', { method: 'POST' });
    const res = await POST(req, createParams({ orgId: 'org-1', inviteId: 'inv-1' }));
    expect(res.status).toBe(401);
  });

  it('accepts invite successfully', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-2');
    vi.mocked(organizationService.acceptInvite).mockResolvedValue({ uid: 'user-2', role: 'member' } as never);
    const req = createTestRequest('/api/v1/organizations/org-1/invites/inv-1', { method: 'POST' });
    const res = await POST(req, createParams({ orgId: 'org-1', inviteId: 'inv-1' }));
    const { status, data } = await parseResponse(res);
    expect(status).toBe(200);
    expect(data).toMatchObject({ success: true });
    expect(organizationService.acceptInvite).toHaveBeenCalledWith('org-1', 'inv-1', 'user-2');
  });
});
