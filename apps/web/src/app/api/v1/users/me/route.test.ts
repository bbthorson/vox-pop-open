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
vi.mock('@/services/users', () => ({
  userService: {
    getUserDataByUid: vi.fn(),
    updateUserProfile: vi.fn(),
  },
}));

import { getAuthenticatedUid } from '@/lib/api/auth-helper';
import { userService } from '@/services/users';
import { GET, PATCH } from './route';

describe('GET /api/v1/users/me', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 401 when unauthenticated', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue(null);
    const req = createTestRequest('/api/v1/users/me');
    const res = await GET(req, createParams({}));
    expect(res.status).toBe(401);
  });

  it('returns 404 when profile not found', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(userService.getUserDataByUid).mockResolvedValue(null);
    const req = createTestRequest('/api/v1/users/me');
    const res = await GET(req, createParams({}));
    expect(res.status).toBe(404);
  });

  it('returns profile for authenticated user', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    const profile = { uid: 'user-1', handle: 'brad', displayName: 'Brad' };
    vi.mocked(userService.getUserDataByUid).mockResolvedValue(profile as never);
    const req = createTestRequest('/api/v1/users/me');
    const res = await GET(req, createParams({}));
    const { status, data } = await parseResponse(res);
    expect(status).toBe(200);
    expect(data).toMatchObject({ handle: 'brad' });
  });
});

describe('PATCH /api/v1/users/me', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 401 when unauthenticated', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue(null);
    const req = createTestRequest('/api/v1/users/me', { method: 'PATCH', body: { displayName: 'New' } });
    const res = await PATCH(req, createParams({}));
    expect(res.status).toBe(401);
  });

  it('returns 400 for invalid fields', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    const req = createTestRequest('/api/v1/users/me', { method: 'PATCH', body: { email: 'not-an-email' } });
    const res = await PATCH(req, createParams({}));
    expect(res.status).toBe(400);
  });

  it('returns success with no changes when body is empty', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    const req = createTestRequest('/api/v1/users/me', { method: 'PATCH', body: {} });
    const res = await PATCH(req, createParams({}));
    const { status, data } = await parseResponse(res);
    expect(status).toBe(200);
    expect(data).toMatchObject({ success: true, message: 'No changes' });
  });

  it('updates profile successfully', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(userService.updateUserProfile).mockResolvedValue(undefined);
    const req = createTestRequest('/api/v1/users/me', { method: 'PATCH', body: { displayName: 'Brad T' } });
    const res = await PATCH(req, createParams({}));
    const { status, data } = await parseResponse(res);
    expect(status).toBe(200);
    expect(data).toMatchObject({ success: true, updates: { displayName: 'Brad T' } });
    expect(userService.updateUserProfile).toHaveBeenCalledWith('user-1', { displayName: 'Brad T' });
  });

  it('returns 409 when handle is taken', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(userService.updateUserProfile).mockRejectedValue(new Error('Handle is already taken'));
    const req = createTestRequest('/api/v1/users/me', { method: 'PATCH', body: { handle: 'taken' } });
    const res = await PATCH(req, createParams({}));
    expect(res.status).toBe(409);
  });
});
