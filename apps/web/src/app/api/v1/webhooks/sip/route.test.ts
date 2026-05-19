import { vi, describe, it, expect, beforeEach } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';
vi.mock('server-only', () => ({}));

vi.mock('@/lib/api/telephony-proxy', () => ({
    proxyToTelephonyAsSystem: vi.fn(),
}));

import { POST } from './route';
import { proxyToTelephonyAsSystem } from '@/lib/api/telephony-proxy';

describe('SIP Webhook proxy', () => {
    beforeEach(() => vi.clearAllMocks());

    it('forwards POST /webhooks/sip to apps/telephony with system-auth', async () => {
        vi.mocked(proxyToTelephonyAsSystem).mockResolvedValue(
            new NextResponse('<Response></Response>', {
                headers: { 'content-type': 'text/xml' },
            }),
        );

        const req = new NextRequest('http://localhost/api/v1/webhooks/sip', {
            method: 'POST',
            body: 'To=sip%3Abrad%40voxpop.com',
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
        });

        const res = await POST(req);
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toBe('text/xml');
        expect(proxyToTelephonyAsSystem).toHaveBeenCalledWith(
            expect.any(Object),
            '/webhooks/sip',
        );
    });
});
