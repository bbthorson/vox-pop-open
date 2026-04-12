import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextResponse } from 'next/server';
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

const mockGet = vi.fn();
const mockUpdate = vi.fn();
const mockDelete = vi.fn();
const mockRevokeRefreshTokens = vi.fn();

vi.mock('@/lib/firebase/admin', () => ({
  getAdminDb: () => ({
    collection: vi.fn((name: string) => ({
      doc: vi.fn((id: string) => ({
        get: mockGet,
        update: mockUpdate,
        delete: mockDelete,
      })),
    })),
  }),
  getAdminAuth: () => ({
    revokeRefreshTokens: mockRevokeRefreshTokens,
  }),
}));

import { getAuthenticatedUid } from '@/lib/api/auth-helper';
import { POST } from './route';

describe('POST /api/v1/users/me/delete', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns 401 when unauthenticated', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue(null);
    const req = createTestRequest('/api/v1/users/me/delete', { method: 'POST', body: { confirm: true } });
    const res = await POST(req, createParams({}));
    expect(res.status).toBe(401);
  });

  it('returns 400 when confirm is missing', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    const req = createTestRequest('/api/v1/users/me/delete', { method: 'POST', body: {} });
    const res = await POST(req, createParams({}));
    expect(res.status).toBe(400);
  });

  it('returns 400 when confirm is false', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    const req = createTestRequest('/api/v1/users/me/delete', { method: 'POST', body: { confirm: false } });
    const res = await POST(req, createParams({}));
    expect(res.status).toBe(400);
  });

  it('deactivates account, releases handle, and revokes tokens', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    mockGet.mockResolvedValue({ data: () => ({ handle: 'brad' }) });
    mockUpdate.mockResolvedValue(undefined);
    mockDelete.mockResolvedValue(undefined);
    mockRevokeRefreshTokens.mockResolvedValue(undefined);

    const req = createTestRequest('/api/v1/users/me/delete', { method: 'POST', body: { confirm: true } });
    const res = await POST(req, createParams({}));
    const { status, data } = await parseResponse(res);

    expect(status).toBe(200);
    expect(data).toMatchObject({ success: true });
    expect(mockUpdate).toHaveBeenCalled();
    expect(mockDelete).toHaveBeenCalled();
    expect(mockRevokeRefreshTokens).toHaveBeenCalledWith('user-1');
  });

  it('skips handle deletion when user has no handle', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    mockGet.mockResolvedValue({ data: () => ({}) });
    mockUpdate.mockResolvedValue(undefined);
    mockRevokeRefreshTokens.mockResolvedValue(undefined);

    const req = createTestRequest('/api/v1/users/me/delete', { method: 'POST', body: { confirm: true } });
    const res = await POST(req, createParams({}));

    expect(res.status).toBe(200);
    expect(mockDelete).not.toHaveBeenCalled();
  });
});
