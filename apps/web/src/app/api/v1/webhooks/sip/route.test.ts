import { vi, describe, it, expect } from 'vitest';
import { NextRequest } from 'next/server';
vi.mock('server-only', () => ({}));

import { POST } from './route';
import { ivrService } from '@/services/ivr';

vi.mock('@/services/ivr', () => ({
    ivrService: {
        handleIncomingCall: vi.fn(),
    },
    serializeIvrResponse: vi.fn(() => '<Response></Response>'),
}));

vi.mock('@/lib/firebase/admin', () => ({
    getAdminDb: vi.fn(),
    getAdminAuth: vi.fn(),
}));

describe('SIP Webhook', () => {
    it('should parse To param and call ivrService', async () => {
        vi.mocked(ivrService.handleIncomingCall).mockResolvedValue([
            { type: 'say', text: 'Hello' },
        ]);

        const formData = new FormData();
        formData.append('To', 'sip:brad@voxpop.com');

        const req = new NextRequest('http://localhost/api/v1/webhooks/sip', {
            method: 'POST',
            body: formData,
        });

        const res = await POST(req);

        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toBe('text/xml');
        expect(ivrService.handleIncomingCall).toHaveBeenCalledWith({
            toAddress: 'sip:brad@voxpop.com',
        });
    });

    it('should return 400 when To param is missing', async () => {
        const formData = new FormData();
        const req = new NextRequest('http://localhost/api/v1/webhooks/sip', {
            method: 'POST',
            body: formData,
        });

        const res = await POST(req);
        expect(res.status).toBe(400);
    });
});
