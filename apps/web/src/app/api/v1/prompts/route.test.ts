import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createTestRequest, createParams, parseResponse, MOCK_RATE_LIMITS } from '@/test/api-helpers';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/api/rate-limit', () => ({
  rateLimit: vi.fn(),
  RATE_LIMITS: MOCK_RATE_LIMITS,
}));
vi.mock('@/lib/api/auth-helper', () => ({
  getAuthenticatedUid: vi.fn(),
  getDecodedAuth: vi.fn(),
}));
vi.mock('@/lib/api/security', () => ({
  verifyOrigin: vi.fn(() => null),
}));
vi.mock('@/lib/logger', () => ({ default: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() }, correlationId: () => 'test-req-id' }));
vi.mock('@/services/prompts', () => ({
  promptService: {
    getPromptsForUser: vi.fn(),
    validateAndCreatePrompt: vi.fn(),
    updatePrompt: vi.fn(),
  },
}));
vi.mock('@/services/organizations', () => ({
  organizationService: { isMember: vi.fn() },
}));
vi.mock('@/lib/api/idempotency', () => ({
  checkIdempotency: vi.fn().mockResolvedValue(null),
  saveIdempotencyResult: vi.fn(),
}));

import { getAuthenticatedUid } from '@/lib/api/auth-helper';
import { promptService } from '@/services/prompts';
import { GET } from './route';

describe('GET /api/v1/prompts', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 401 when unauthenticated', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue(null);
    const req = createTestRequest('/api/v1/prompts');
    const res = await GET(req, createParams({}));
    expect(res.status).toBe(401);
  });

  it('returns paginated prompts', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(promptService.getPromptsForUser).mockResolvedValue([]);
    const req = createTestRequest('/api/v1/prompts?limit=10');
    const res = await GET(req, createParams({}));
    const { status, data } = await parseResponse(res);
    expect(status).toBe(200);
    expect(data).toMatchObject({ success: true, data: [] });
  });
});
