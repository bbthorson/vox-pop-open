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
vi.mock('@/services/organizations', () => ({
  organizationService: { isMember: vi.fn() },
}));
vi.mock('@/services/prompts', () => ({
  promptService: { getPromptsForOrgContext: vi.fn() },
}));

import { getAuthenticatedUid } from '@/lib/api/auth-helper';
import { organizationService } from '@/services/organizations';
import { promptService } from '@/services/prompts';
import { GET } from './route';

describe('GET /api/v1/organizations/:orgId/prompts', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 403 for non-members', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(organizationService.isMember).mockResolvedValue(false);
    const req = createTestRequest('/api/v1/organizations/org-1/prompts');
    const res = await GET(req, createParams({ orgId: 'org-1' }));
    expect(res.status).toBe(403);
  });

  it('returns prompts for members', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(organizationService.isMember).mockResolvedValue(true);
    vi.mocked(promptService.getPromptsForOrgContext).mockResolvedValue([
      { record: { id: 'p-1' } },
    ] as never);

    const req = createTestRequest('/api/v1/organizations/org-1/prompts');
    const res = await GET(req, createParams({ orgId: 'org-1' }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toHaveLength(1);
  });

  it('returns 400 on invalid limit (e.g. limit=0 would otherwise crash nextCursor)', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(organizationService.isMember).mockResolvedValue(true);
    const req = createTestRequest('/api/v1/organizations/org-1/prompts?limit=0');
    const res = await GET(req, createParams({ orgId: 'org-1' }));
    expect(res.status).toBe(400);
    expect(promptService.getPromptsForOrgContext).not.toHaveBeenCalled();
  });

  it('returns nextCursor=null when zero prompts are returned (empty-page guard)', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(organizationService.isMember).mockResolvedValue(true);
    vi.mocked(promptService.getPromptsForOrgContext).mockResolvedValue([]);
    const req = createTestRequest('/api/v1/organizations/org-1/prompts');
    const res = await GET(req, createParams({ orgId: 'org-1' }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.nextCursor).toBeNull();
  });
});
