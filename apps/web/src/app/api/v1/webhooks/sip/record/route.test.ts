import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('server-only', () => ({}));
vi.mock('@/services/ivr', () => ({
  ivrService: { handleRecordingComplete: vi.fn() },
  serializeIvrResponse: vi.fn(() => '<Response></Response>'),
}));
vi.mock('@/lib/firebase/admin', () => ({
  getAdminDb: vi.fn(),
  getAdminAuth: vi.fn(),
}));

import { ivrService } from '@/services/ivr';
import { POST } from './route';

describe('POST /api/v1/webhooks/sip/record', () => {
  beforeEach(() => vi.clearAllMocks());

  it('processes recording and returns TwiML', async () => {
    vi.mocked(ivrService.handleRecordingComplete).mockResolvedValue([{ type: 'say', text: 'Thank you' }] as never);
    const formData = new FormData();
    formData.append('RecordingUrl', 'https://api.twilio.com/rec/123');
    formData.append('Caller', '+15551234567');
    const req = new NextRequest('http://localhost/api/v1/webhooks/sip/record?promptId=p-1', {
      method: 'POST', body: formData,
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/xml');
  });

  it('passes empty promptId when param is missing', async () => {
    vi.mocked(ivrService.handleRecordingComplete).mockResolvedValue([{ type: 'say', text: 'Error' }] as never);
    const formData = new FormData();
    const req = new NextRequest('http://localhost/api/v1/webhooks/sip/record', {
      method: 'POST', body: formData,
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    expect(ivrService.handleRecordingComplete).toHaveBeenCalledWith(expect.objectContaining({ promptId: '' }));
  });
});
