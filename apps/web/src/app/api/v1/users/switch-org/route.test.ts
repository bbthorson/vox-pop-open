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

const mockGetUser = vi.fn();
const mockSetCustomUserClaims = vi.fn();
vi.mock('@/lib/firebase/admin', () => ({
  getAdminAuth: () => ({
    getUser: mockGetUser,
    setCustomUserClaims: mockSetCustomUserClaims,
  }),
}));
vi.mock('@/services/organizations', () => ({
  organizationService: {
    getMemberRole: vi.fn(),
    getUserOrganizations: vi.fn(),
  },
}));

import { getAuthenticatedUid } from '@/lib/api/auth-helper';
import { organizationService } from '@/services/organizations';
import { POST } from './route';

describe('POST /api/v1/users/switch-org', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 401 when unauthenticated', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue(null);
    const req = createTestRequest('/api/v1/users/switch-org', { method: 'POST', body: { orgId: 'org-1' } });
    const res = await POST(req, createParams({}));
    expect(res.status).toBe(401);
  });

  it('switches to org context', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(organizationService.getMemberRole).mockResolvedValue('member');
    vi.mocked(organizationService.getUserOrganizations).mockResolvedValue([{ id: 'org-1', role: 'member' }] as never);
    mockGetUser.mockResolvedValue({ customClaims: {} });
    mockSetCustomUserClaims.mockResolvedValue(undefined);

    const req = createTestRequest('/api/v1/users/switch-org', { method: 'POST', body: { orgId: 'org-1' } });
    const res = await POST(req, createParams({}));
    const { status, data } = await parseResponse(res);
    expect(status).toBe(200);
    expect(data).toMatchObject({ success: true });
  });

  it('switches to personal context with null orgId', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(organizationService.getUserOrganizations).mockResolvedValue([]);
    mockGetUser.mockResolvedValue({ customClaims: {} });
    mockSetCustomUserClaims.mockResolvedValue(undefined);

    const req = createTestRequest('/api/v1/users/switch-org', { method: 'POST', body: { orgId: null } });
    const res = await POST(req, createParams({}));
    expect(res.status).toBe(200);
  });
});
