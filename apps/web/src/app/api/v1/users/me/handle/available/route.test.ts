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

const mockDocGet = vi.fn();
vi.mock('@/lib/firebase/admin', () => ({
  getAdminDb: () => ({
    collection: vi.fn(() => ({
      doc: vi.fn(() => ({
        get: mockDocGet,
      })),
    })),
  }),
}));

import { getAuthenticatedUid } from '@/lib/api/auth-helper';
import { GET } from './route';

describe('GET /api/v1/users/me/handle/available', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 401 when unauthenticated', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue(null);
    const req = createTestRequest('/api/v1/users/me/handle/available?candidate=brad');
    const res = await GET(req, createParams({}));
    expect(res.status).toBe(401);
  });

  it('returns available true when handle is free', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    mockDocGet.mockResolvedValue({ exists: false });
    const req = createTestRequest('/api/v1/users/me/handle/available?candidate=newhandle');
    const res = await GET(req, createParams({}));
    const { status, data } = await parseResponse(res);
    expect(status).toBe(200);
    expect(data).toMatchObject({ available: true });
  });
});
