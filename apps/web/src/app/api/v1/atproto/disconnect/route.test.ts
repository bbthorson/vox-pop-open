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

const mockUpdate = vi.fn();
vi.mock('@/lib/firebase/admin', () => ({
  getAdminDb: () => ({
    collection: vi.fn(() => ({
      doc: vi.fn(() => ({
        update: mockUpdate,
      })),
    })),
  }),
}));

import { getAuthenticatedUid } from '@/lib/api/auth-helper';
import { POST } from './route';

describe('POST /api/v1/atproto/disconnect', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 401 when unauthenticated', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue(null);
    const req = createTestRequest('/api/v1/atproto/disconnect', { method: 'POST' });
    const res = await POST(req, createParams({}));
    expect(res.status).toBe(401);
  });

  it('disconnects AT Proto identity', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    mockUpdate.mockResolvedValue(undefined);
    const req = createTestRequest('/api/v1/atproto/disconnect', { method: 'POST' });
    const res = await POST(req, createParams({}));
    expect(res.status).toBe(200);
    expect(mockUpdate).toHaveBeenCalled();
  });
});
