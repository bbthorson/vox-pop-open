import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createTestRequest, createParams, MOCK_RATE_LIMITS } from '@/test/api-helpers';
import { NotFoundError, ForbiddenError } from 'shared/errors';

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
    getReplyRecord: vi.fn(),
    updateReplyNotes: vi.fn(),
  },
}));
vi.mock('@/services/prompts', () => ({
  promptService: {
    getPromptRecord: vi.fn(),
  },
}));

import { getAuthenticatedUid } from '@/lib/api/auth-helper';
import { replyService } from '@/services/replies';
import { promptService } from '@/services/prompts';
import { PATCH } from './route';

describe('PATCH /api/v1/replies/:replyId/notes', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 401 when unauthenticated', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue(null);
    const req = createTestRequest('/api/v1/replies/r-1/notes', { method: 'PATCH', body: { notes: 'test' } });
    const res = await PATCH(req, createParams({ replyId: 'r-1' }));
    expect(res.status).toBe(401);
  });

  it('returns 404 when reply not found', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(replyService.getReplyRecord).mockResolvedValue(null);
    const req = createTestRequest('/api/v1/replies/r-1/notes', { method: 'PATCH', body: { notes: 'test' } });
    const res = await PATCH(req, createParams({ replyId: 'r-1' }));
    expect(res.status).toBe(404);
  });

  it('returns 403 when user does not own the prompt', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(replyService.getReplyRecord).mockResolvedValue({ promptId: 'p-1' } as never);
    vi.mocked(promptService.getPromptRecord).mockResolvedValue({ authorId: 'other-user' } as never);
    const req = createTestRequest('/api/v1/replies/r-1/notes', { method: 'PATCH', body: { notes: 'test' } });
    const res = await PATCH(req, createParams({ replyId: 'r-1' }));
    expect(res.status).toBe(403);
  });

  it('updates notes successfully', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(replyService.getReplyRecord).mockResolvedValue({ promptId: 'p-1' } as never);
    vi.mocked(promptService.getPromptRecord).mockResolvedValue({ authorId: 'user-1' } as never);
    vi.mocked(replyService.updateReplyNotes).mockResolvedValue(undefined);
    const req = createTestRequest('/api/v1/replies/r-1/notes', { method: 'PATCH', body: { notes: 'Great reply!' } });
    const res = await PATCH(req, createParams({ replyId: 'r-1' }));
    expect(res.status).toBe(200);
  });
});
