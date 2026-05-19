import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextResponse } from 'next/server';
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
vi.mock('@/lib/api/telephony-proxy', () => ({
  proxyToTelephonyAsUser: vi.fn(),
}));

import { getAuthenticatedUid } from '@/lib/api/auth-helper';
import { proxyToTelephonyAsUser } from '@/lib/api/telephony-proxy';
import { GET } from './route';

describe('GET /api/v1/users/me/phone-lookup', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 401 when unauthenticated', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue(null);
    const req = createTestRequest('/api/v1/users/me/phone-lookup?phone=%2B15551234567');
    const res = await GET(req, createParams({}));
    expect(res.status).toBe(401);
    expect(proxyToTelephonyAsUser).not.toHaveBeenCalled();
  });

  it('proxies the lookup request to apps/telephony with query string', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(proxyToTelephonyAsUser).mockResolvedValue(
      NextResponse.json({ success: true, data: { lineType: 'mobile' } }),
    );
    const req = createTestRequest('/api/v1/users/me/phone-lookup?phone=%2B15551234567');
    const res = await GET(req, createParams({}));
    expect(res.status).toBe(200);
    expect(proxyToTelephonyAsUser).toHaveBeenCalledWith(
      expect.any(Object),
      '/users/me/phone-lookup',
    );
  });
});
