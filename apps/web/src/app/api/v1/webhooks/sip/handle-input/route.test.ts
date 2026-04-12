import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('server-only', () => ({}));
vi.mock('@/services/ivr', () => ({
  ivrService: { handleDigitInput: vi.fn() },
  serializeIvrResponse: vi.fn(() => '<Response></Response>'),
}));
vi.mock('@/lib/firebase/admin', () => ({
  getAdminDb: vi.fn(),
  getAdminAuth: vi.fn(),
}));

import { ivrService, serializeIvrResponse } from '@/services/ivr';
import { POST } from './route';

describe('POST /api/v1/webhooks/sip/handle-input', () => {
  beforeEach(() => vi.clearAllMocks());

  it('handles digit input and returns TwiML', async () => {
    vi.mocked(ivrService.handleDigitInput).mockResolvedValue([{ type: 'say', text: 'Got it' }] as never);
    const formData = new FormData();
    formData.append('Digits', '1');
    const req = new NextRequest('http://localhost/api/v1/webhooks/sip/handle-input?userId=user-1', {
      method: 'POST', body: formData,
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/xml');
  });

  it('passes empty userId when param is missing', async () => {
    vi.mocked(ivrService.handleDigitInput).mockResolvedValue([{ type: 'say', text: 'Error' }] as never);
    const formData = new FormData();
    formData.append('Digits', '1');
    const req = new NextRequest('http://localhost/api/v1/webhooks/sip/handle-input', {
      method: 'POST', body: formData,
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    expect(ivrService.handleDigitInput).toHaveBeenCalledWith({ userId: '', digits: '1' });
  });
});
