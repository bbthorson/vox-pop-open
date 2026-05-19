import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/api/telephony-proxy', () => ({
    proxyToTelephonyAsSystem: vi.fn(),
}));

import { POST } from './route';
import { proxyToTelephonyAsSystem } from '@/lib/api/telephony-proxy';

describe('POST /api/v1/webhooks/sip/verify-callback proxy', () => {
    beforeEach(() => vi.clearAllMocks());

    it('forwards to apps/telephony with system-auth, preserving uid query', async () => {
        vi.mocked(proxyToTelephonyAsSystem).mockResolvedValue(
            new NextResponse('<Response></Response>', { headers: { 'content-type': 'text/xml' } }),
        );
        const req = new NextRequest('http://localhost/api/v1/webhooks/sip/verify-callback?uid=user-1', {
            method: 'POST',
            body: 'ForwardedFrom=%2B15551234567',
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
        });
        const res = await POST(req);
        expect(res.status).toBe(200);
        expect(proxyToTelephonyAsSystem).toHaveBeenCalledWith(
            expect.any(Object),
            '/webhooks/sip/verify-callback',
        );
    });
});
