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
vi.mock('@/config/app', () => ({
  APP_CONFIG: { BASE_URL: 'https://voxpop.app' },
}));
vi.mock('@/services/ivr', () => ({
  getForwardingConfig: vi.fn(),
  updateVerificationStatus: vi.fn(),
  placeVerificationCall: vi.fn(),
}));

import { getAuthenticatedUid } from '@/lib/api/auth-helper';
import { getForwardingConfig, updateVerificationStatus, placeVerificationCall } from '@/services/ivr';
import { POST } from './route';

describe('POST /api/v1/users/me/call-forwarding/verify', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 401 when unauthenticated', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue(null);
    const req = createTestRequest('/api/v1/users/me/call-forwarding/verify', { method: 'POST' });
    const res = await POST(req, createParams({}));
    expect(res.status).toBe(401);
  });

  it('returns 404 when no forwarding configured', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(getForwardingConfig).mockResolvedValue(null);
    const req = createTestRequest('/api/v1/users/me/call-forwarding/verify', { method: 'POST' });
    const res = await POST(req, createParams({}));
    expect(res.status).toBe(404);
  });

  it('returns 409 when already verified', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(getForwardingConfig).mockResolvedValue({ verificationStatus: 'verified', verificationAttempts: 1 } as never);
    const req = createTestRequest('/api/v1/users/me/call-forwarding/verify', { method: 'POST' });
    const res = await POST(req, createParams({}));
    expect(res.status).toBe(409);
  });

  it('returns 429 when max attempts exceeded', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(getForwardingConfig).mockResolvedValue({ verificationStatus: 'pending', verificationAttempts: 5 } as never);
    const req = createTestRequest('/api/v1/users/me/call-forwarding/verify', { method: 'POST' });
    const res = await POST(req, createParams({}));
    expect(res.status).toBe(429);
  });

  it('places verification call successfully', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(getForwardingConfig).mockResolvedValue({
      phoneNumber: '+15551234567', voxpopNumber: '+15559876543',
      verificationStatus: 'pending', verificationAttempts: 0,
    } as never);
    vi.mocked(updateVerificationStatus).mockResolvedValue(undefined as any);
    vi.mocked(placeVerificationCall).mockResolvedValue(undefined as any);

    const req = createTestRequest('/api/v1/users/me/call-forwarding/verify', { method: 'POST' });
    const res = await POST(req, createParams({}));
    const { status, data } = await parseResponse(res);
    expect(status).toBe(200);
    expect(data).toMatchObject({ success: true });
    expect(placeVerificationCall).toHaveBeenCalled();
  });

  it('returns 502 when call placement fails', async () => {
    vi.mocked(getAuthenticatedUid).mockResolvedValue('user-1');
    vi.mocked(getForwardingConfig).mockResolvedValue({
      phoneNumber: '+15551234567', voxpopNumber: '+15559876543',
      verificationStatus: 'pending', verificationAttempts: 0,
    } as never);
    vi.mocked(updateVerificationStatus).mockResolvedValue(undefined as any);
    vi.mocked(placeVerificationCall).mockRejectedValue(new Error('Twilio error'));

    const req = createTestRequest('/api/v1/users/me/call-forwarding/verify', { method: 'POST' });
    const res = await POST(req, createParams({}));
    expect(res.status).toBe(502);
  });
});
