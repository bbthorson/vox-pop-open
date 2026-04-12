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
vi.mock('@/services/ivr', () => ({
  getForwardingConfig: vi.fn(),
  setupForwarding: vi.fn(),
  removeForwarding: vi.fn(),
}));

import { getAuthenticatedUid } from '@/lib/api/auth-helper';
import { getForwardingConfig, setupForwarding } from '@/services/ivr';
import { GET, POST } from './route';

describe('GET /api/v1/users/me/call-forwarding', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 401 when unauthenticated', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue(null);
    const req = createTestRequest('/api/v1/users/me/call-forwarding');
    const res = await GET(req, createParams({}));
    expect(res.status).toBe(401);
  });

  it('returns forwarding config', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(getForwardingConfig).mockResolvedValue({ phoneNumber: '+15551234567', tier: 'free', status: 'verified' } as never);
    const req = createTestRequest('/api/v1/users/me/call-forwarding');
    const res = await GET(req, createParams({}));
    expect(res.status).toBe(200);
  });
});

describe('POST /api/v1/users/me/call-forwarding', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 400 for invalid phone number', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(getForwardingConfig).mockResolvedValue(null);
    const req = createTestRequest('/api/v1/users/me/call-forwarding', {
      method: 'POST', body: { phoneNumber: 'abc', tier: 'free' },
    });
    const res = await POST(req, createParams({}));
    expect(res.status).toBe(400);
  });

  it('sets up forwarding successfully', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(getForwardingConfig).mockResolvedValue(null);
    vi.mocked(setupForwarding).mockResolvedValue({ phoneNumber: '+15551234567', tier: 'free' } as never);
    const req = createTestRequest('/api/v1/users/me/call-forwarding', {
      method: 'POST', body: { phoneNumber: '+15551234567', tier: 'free' },
    });
    const res = await POST(req, createParams({}));
    expect(res.status).toBe(200);
  });
});
