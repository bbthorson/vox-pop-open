import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('server-only', () => ({}));
vi.mock('@/services/ivr', () => ({
  serializeIvrResponse: vi.fn((actions) => `<Response>${JSON.stringify(actions)}</Response>`),
  getForwardingConfig: vi.fn(),
  updateVerificationStatus: vi.fn(),
}));
vi.mock('@/lib/firebase/admin', () => ({
  getAdminDb: vi.fn(),
  getAdminAuth: vi.fn(),
}));

import { getForwardingConfig, updateVerificationStatus } from '@/services/ivr';
import { POST } from './route';

describe('POST /api/v1/webhooks/sip/verify-callback', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns TwiML error when uid param is missing', async () => {
    const formData = new FormData();
    const req = new NextRequest('http://localhost/api/v1/webhooks/sip/verify-callback', {
      method: 'POST', body: formData,
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/xml');
    const body = await res.text();
    expect(body).toContain('Missing user reference');
  });

  it('returns TwiML error when no config found', async () => {
    vi.mocked(getForwardingConfig).mockResolvedValue(null);
    const formData = new FormData();
    const req = new NextRequest('http://localhost/api/v1/webhooks/sip/verify-callback?uid=user-1', {
      method: 'POST', body: formData,
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain('No forwarding configuration');
  });

  it('verifies paid tier when Called matches voxpopNumber', async () => {
    vi.mocked(getForwardingConfig).mockResolvedValue({
      tier: 'paid', voxpopNumber: '+15559876543', phoneNumber: '+15551234567',
    } as never);
    vi.mocked(updateVerificationStatus).mockResolvedValue(undefined);

    const formData = new FormData();
    formData.append('Called', '+15559876543');
    const req = new NextRequest('http://localhost/api/v1/webhooks/sip/verify-callback?uid=user-1', {
      method: 'POST', body: formData,
    });
    const res = await POST(req);
    const body = await res.text();
    expect(body).toContain('verified');
    expect(updateVerificationStatus).toHaveBeenCalledWith('user-1', 'verified');
  });

  it('verifies free tier when ForwardedFrom matches phone', async () => {
    vi.mocked(getForwardingConfig).mockResolvedValue({
      tier: 'free', voxpopNumber: '+15559876543', phoneNumber: '+15551234567',
    } as never);
    vi.mocked(updateVerificationStatus).mockResolvedValue(undefined);

    const formData = new FormData();
    formData.append('ForwardedFrom', '+15551234567');
    const req = new NextRequest('http://localhost/api/v1/webhooks/sip/verify-callback?uid=user-1', {
      method: 'POST', body: formData,
    });
    const res = await POST(req);
    const body = await res.text();
    expect(body).toContain('verified');
  });

  it('fails verification when headers do not match', async () => {
    vi.mocked(getForwardingConfig).mockResolvedValue({
      tier: 'free', voxpopNumber: '+15559876543', phoneNumber: '+15551234567',
    } as never);
    vi.mocked(updateVerificationStatus).mockResolvedValue(undefined);

    const formData = new FormData();
    formData.append('ForwardedFrom', '+10000000000');
    const req = new NextRequest('http://localhost/api/v1/webhooks/sip/verify-callback?uid=user-1', {
      method: 'POST', body: formData,
    });
    const res = await POST(req);
    const body = await res.text();
    expect(body).toContain('could not verify');
    expect(updateVerificationStatus).toHaveBeenCalledWith('user-1', 'failed', expect.any(String));
  });
});
