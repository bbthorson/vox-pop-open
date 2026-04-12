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
vi.mock('@/services/replies', () => ({
  replyService: {
    bulkMarkRead: vi.fn(),
    bulkUpdateStatus: vi.fn(),
  },
}));

import { getAuthenticatedUid } from '@/lib/api/auth-helper';
import { replyService } from '@/services/replies';
import { POST } from './route';

describe('POST /api/v1/replies/bulk-action', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 401 when unauthenticated', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue(null);
    const req = createTestRequest('/api/v1/replies/bulk-action', {
      method: 'POST', body: { replyIds: ['r1'], action: 'markRead' },
    });
    const res = await POST(req, createParams({}));
    expect(res.status).toBe(401);
  });

  it('returns 400 for invalid action', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    const req = createTestRequest('/api/v1/replies/bulk-action', {
      method: 'POST', body: { replyIds: ['r1'], action: 'nuke' },
    });
    const res = await POST(req, createParams({}));
    expect(res.status).toBe(400);
  });

  it('handles markRead action', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(replyService.bulkMarkRead).mockResolvedValue(undefined);
    const req = createTestRequest('/api/v1/replies/bulk-action', {
      method: 'POST', body: { replyIds: ['r1', 'r2'], action: 'markRead' },
    });
    const res = await POST(req, createParams({}));
    const { status, data } = await parseResponse(res);
    expect(status).toBe(200);
    expect(data).toMatchObject({ status: 'success', count: 2 });
    expect(replyService.bulkMarkRead).toHaveBeenCalledWith(['r1', 'r2'], 'user-1');
  });

  it('handles archive action', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(replyService.bulkUpdateStatus).mockResolvedValue(undefined);
    const req = createTestRequest('/api/v1/replies/bulk-action', {
      method: 'POST', body: { replyIds: ['r1'], action: 'archive' },
    });
    const res = await POST(req, createParams({}));
    expect(res.status).toBe(200);
    expect(replyService.bulkUpdateStatus).toHaveBeenCalledWith(['r1'], 'archived', 'user-1');
  });

  it('handles delete action', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(replyService.bulkUpdateStatus).mockResolvedValue(undefined);
    const req = createTestRequest('/api/v1/replies/bulk-action', {
      method: 'POST', body: { replyIds: ['r1'], action: 'delete' },
    });
    const res = await POST(req, createParams({}));
    const { status, data } = await parseResponse(res);
    expect(status).toBe(200);
    expect(data).toMatchObject({ status: 'success', count: 1 });
    expect(replyService.bulkUpdateStatus).toHaveBeenCalledWith(['r1'], 'deleted', 'user-1');
  });

  it('handles restore action', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(replyService.bulkUpdateStatus).mockResolvedValue(undefined);
    const req = createTestRequest('/api/v1/replies/bulk-action', {
      method: 'POST', body: { replyIds: ['r1'], action: 'restore' },
    });
    const res = await POST(req, createParams({}));
    const { status, data } = await parseResponse(res);
    expect(status).toBe(200);
    expect(data).toMatchObject({ status: 'success', count: 1 });
    expect(replyService.bulkUpdateStatus).toHaveBeenCalledWith(['r1'], 'live', 'user-1');
  });
});
