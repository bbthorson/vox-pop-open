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
import { GET, POST, DELETE } from './route';

describe('GET /api/v1/users/me/call-forwarding', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 401 when unauthenticated', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue(null);
    const req = createTestRequest('/api/v1/users/me/call-forwarding');
    const res = await GET(req, createParams({}));
    expect(res.status).toBe(401);
    expect(proxyToTelephonyAsUser).not.toHaveBeenCalled();
  });

  it('proxies to apps/telephony with the user bearer', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(proxyToTelephonyAsUser).mockResolvedValue(
      NextResponse.json({ success: true, data: { phoneNumber: '+1' } }),
    );
    const req = createTestRequest('/api/v1/users/me/call-forwarding');
    const res = await GET(req, createParams({}));
    expect(res.status).toBe(200);
    expect(proxyToTelephonyAsUser).toHaveBeenCalledWith(
      expect.any(Object),
      '/users/me/call-forwarding',
    );
  });
});

describe('POST /api/v1/users/me/call-forwarding', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 401 when unauthenticated', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue(null);
    const req = createTestRequest('/api/v1/users/me/call-forwarding', {
      method: 'POST',
      body: { phoneNumber: '+15551234567', tier: 'free' },
    });
    const res = await POST(req, createParams({}));
    expect(res.status).toBe(401);
  });

  it('proxies to apps/telephony with uid injected into body', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(proxyToTelephonyAsUser).mockResolvedValue(
      NextResponse.json({ success: true }),
    );
    const req = createTestRequest('/api/v1/users/me/call-forwarding', {
      method: 'POST',
      body: { phoneNumber: '+15551234567', tier: 'free' },
    });
    const res = await POST(req, createParams({}));
    expect(res.status).toBe(200);
    expect(proxyToTelephonyAsUser).toHaveBeenCalled();
    const [proxiedReq, path] = vi.mocked(proxyToTelephonyAsUser).mock.calls[0];
    expect(path).toBe('/users/me/call-forwarding');
    const body = await (proxiedReq as Request).json();
    expect(body.uid).toBe('user-1');
    expect(body.phoneNumber).toBe('+15551234567');
  });

  it('returns 400 on invalid JSON', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    const req = createTestRequest('/api/v1/users/me/call-forwarding', {
      method: 'POST',
    });
    // Override the body to bad text
    const badReq = new Request(req.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: 'not-json',
    });
    const res = await POST(badReq as never, createParams({}));
    expect(res.status).toBe(400);
  });
});

describe('DELETE /api/v1/users/me/call-forwarding', () => {
  beforeEach(() => vi.clearAllMocks());

  it('proxies the delete to apps/telephony', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(proxyToTelephonyAsUser).mockResolvedValue(new NextResponse(null, { status: 204 }));
    const req = createTestRequest('/api/v1/users/me/call-forwarding', { method: 'DELETE' });
    const res = await DELETE(req, createParams({}));
    expect(res.status).toBe(204);
    expect(proxyToTelephonyAsUser).toHaveBeenCalledWith(
      expect.any(Object),
      '/users/me/call-forwarding',
    );
  });
});
