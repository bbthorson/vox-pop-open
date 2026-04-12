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
vi.mock('@/services/replies', () => ({
  replyService: {
    updateReplyStatus: vi.fn(),
  },
}));

import { getAuthenticatedUid } from '@/lib/api/auth-helper';
import { replyService } from '@/services/replies';
import { PATCH } from './route';

describe('PATCH /api/v1/replies/:replyId/status', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 401 when unauthenticated', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue(null);
    const req = createTestRequest('/api/v1/replies/r-1/status', { method: 'PATCH', body: { status: 'archived' } });
    const res = await PATCH(req, createParams({ replyId: 'r-1' }));
    expect(res.status).toBe(401);
  });

  it('returns 400 for invalid status', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    const req = createTestRequest('/api/v1/replies/r-1/status', { method: 'PATCH', body: { status: 'invalid' } });
    const res = await PATCH(req, createParams({ replyId: 'r-1' }));
    expect(res.status).toBe(400);
  });

  it('updates status successfully', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(replyService.updateReplyStatus).mockResolvedValue(undefined);
    const req = createTestRequest('/api/v1/replies/r-1/status', { method: 'PATCH', body: { status: 'archived' } });
    const res = await PATCH(req, createParams({ replyId: 'r-1' }));
    expect(res.status).toBe(200);
    expect(replyService.updateReplyStatus).toHaveBeenCalledWith('r-1', 'archived', 'user-1');
  });
});
