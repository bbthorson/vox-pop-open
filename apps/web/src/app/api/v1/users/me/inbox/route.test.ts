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
vi.mock('@/services/users', () => ({
  userService: { getUserDataByUid: vi.fn() },
}));
vi.mock('@/services/prompts', () => ({
  promptService: { getPromptsForUser: vi.fn() },
}));
vi.mock('@/services/replies', () => ({
  replyService: { getRepliesForPrompts: vi.fn() },
}));

import { getAuthenticatedUid } from '@/lib/api/auth-helper';
import { userService } from '@/services/users';
import { promptService } from '@/services/prompts';
import { replyService } from '@/services/replies';
import { GET } from './route';

describe('GET /api/v1/users/me/inbox', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 401 when unauthenticated', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue(null);
    const req = createTestRequest('/api/v1/users/me/inbox');
    const res = await GET(req, createParams({}));
    expect(res.status).toBe(401);
  });

  it('returns inbox replies', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(userService.getUserDataByUid).mockResolvedValue({ uid: 'user-1', handle: 'brad' } as never);
    vi.mocked(promptService.getPromptsForUser).mockResolvedValue([{ record: { id: 'p-1' } }] as never);
    vi.mocked(replyService.getRepliesForPrompts).mockResolvedValue(new Map());
    const req = createTestRequest('/api/v1/users/me/inbox');
    const res = await GET(req, createParams({}));
    expect(res.status).toBe(200);
  });
});
