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
vi.mock('@/services/prompts', () => ({
  promptService: {
    getPromptRecord: vi.fn(),
    updatePromptStatus: vi.fn(),
  },
}));
vi.mock('@/services/organizations', () => ({
  organizationService: { isMember: vi.fn() },
}));

import { getAuthenticatedUid } from '@/lib/api/auth-helper';
import { promptService } from '@/services/prompts';
import { PATCH } from './route';

describe('PATCH /api/v1/prompts/:promptId/status', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 401 when unauthenticated', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue(null);
    const req = createTestRequest('/api/v1/prompts/p-1/status', { method: 'PATCH', body: { status: 'archived' } });
    const res = await PATCH(req, createParams({ promptId: 'p-1' }));
    expect(res.status).toBe(401);
  });

  it('returns 400 for invalid status', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    const req = createTestRequest('/api/v1/prompts/p-1/status', { method: 'PATCH', body: { status: 'deleted' } });
    const res = await PATCH(req, createParams({ promptId: 'p-1' }));
    expect(res.status).toBe(400);
  });

  it('returns 404 when prompt not found', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(promptService.getPromptRecord).mockResolvedValue(null);
    const req = createTestRequest('/api/v1/prompts/p-1/status', { method: 'PATCH', body: { status: 'archived' } });
    const res = await PATCH(req, createParams({ promptId: 'p-1' }));
    expect(res.status).toBe(404);
  });

  it('returns 403 when not owner', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(promptService.getPromptRecord).mockResolvedValue({ authorId: 'other-user' } as never);
    const req = createTestRequest('/api/v1/prompts/p-1/status', { method: 'PATCH', body: { status: 'archived' } });
    const res = await PATCH(req, createParams({ promptId: 'p-1' }));
    expect(res.status).toBe(403);
  });

  it('updates status successfully', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(promptService.getPromptRecord).mockResolvedValue({ authorId: 'user-1' } as never);
    vi.mocked(promptService.updatePromptStatus).mockResolvedValue(undefined);
    const req = createTestRequest('/api/v1/prompts/p-1/status', { method: 'PATCH', body: { status: 'archived' } });
    const res = await PATCH(req, createParams({ promptId: 'p-1' }));
    const { status, data } = await parseResponse(res);
    expect(status).toBe(200);
    expect(data).toMatchObject({ success: true, status: 'archived' });
  });
});
