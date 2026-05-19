import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({
    cookies: async () => ({ get: () => undefined }),
}));
vi.mock('@/lib/constants', () => ({
    SESSION_COOKIE_NAME: '__session',
}));

import {
    proxyToTelephonyAsUser,
    proxyToTelephonyAsSystem,
} from './telephony-proxy';

const originalFetch = globalThis.fetch;
const originalBase = process.env.TELEPHONY_BASE_URL;
const originalToken = process.env.SYSTEM_AUTH_TOKEN;

const TELEPHONY_BASE = 'https://telephony.test';
const SYSTEM_TOKEN = 'test-system-token';

beforeEach(() => {
    process.env.TELEPHONY_BASE_URL = TELEPHONY_BASE;
    process.env.SYSTEM_AUTH_TOKEN = SYSTEM_TOKEN;
});

afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalBase === undefined) delete process.env.TELEPHONY_BASE_URL;
    else process.env.TELEPHONY_BASE_URL = originalBase;
    if (originalToken === undefined) delete process.env.SYSTEM_AUTH_TOKEN;
    else process.env.SYSTEM_AUTH_TOKEN = originalToken;
});

function mockFetch(response: { status?: number; body?: string; contentType?: string }) {
    const fn: ReturnType<typeof vi.fn<typeof fetch>> = vi.fn(async () => {
        return new Response(response.body ?? '', {
            status: response.status ?? 200,
            headers: { 'content-type': response.contentType ?? 'application/json' },
        });
    });
    globalThis.fetch = fn as unknown as typeof fetch;
    return fn;
}

describe('proxyToTelephonyAsUser', () => {
    it('returns 401 when no bearer in request', async () => {
        const req = new NextRequest('http://localhost/api/v1/users/me/call-forwarding');
        const res = await proxyToTelephonyAsUser(req, '/users/me/call-forwarding');
        expect(res.status).toBe(401);
    });

    it('forwards the bearer to apps/telephony and preserves query string', async () => {
        const fn = mockFetch({ body: JSON.stringify({ success: true }) });
        const req = new NextRequest('http://localhost/api/v1/users/me/phone-lookup?phone=%2B15551234567', {
            headers: { authorization: 'Bearer user-token' },
        });

        const res = await proxyToTelephonyAsUser(req, '/users/me/phone-lookup');

        expect(res.status).toBe(200);
        const [url, init] = fn.mock.calls[0];
        expect(url).toBe(`${TELEPHONY_BASE}/users/me/phone-lookup?phone=%2B15551234567`);
        expect((init as RequestInit).headers).toMatchObject({
            authorization: 'Bearer user-token',
        });
    });

    it('returns 500 when TELEPHONY_BASE_URL is unset', async () => {
        delete process.env.TELEPHONY_BASE_URL;
        const req = new NextRequest('http://localhost/anything', {
            headers: { authorization: 'Bearer user-token' },
        });
        const res = await proxyToTelephonyAsUser(req, '/anything');
        expect(res.status).toBe(500);
    });

    it('forwards POST body and content-type', async () => {
        const fn = mockFetch({ body: JSON.stringify({ success: true }) });
        const req = new NextRequest('http://localhost/api/v1/users/me/call-forwarding', {
            method: 'POST',
            headers: { authorization: 'Bearer user-token', 'content-type': 'application/json' },
            body: JSON.stringify({ phoneNumber: '+15551234567' }),
        });
        await proxyToTelephonyAsUser(req, '/users/me/call-forwarding');
        const [, init] = fn.mock.calls[0];
        expect((init as RequestInit).method).toBe('POST');
        expect((init as RequestInit).body).toBe(JSON.stringify({ phoneNumber: '+15551234567' }));
    });

    it('returns 504 on upstream timeout (AbortError)', async () => {
        globalThis.fetch = vi.fn(async () => {
            throw Object.assign(new Error('timeout'), { name: 'AbortError' });
        }) as unknown as typeof fetch;

        const req = new NextRequest('http://localhost/anything', {
            headers: { authorization: 'Bearer user-token' },
        });
        const res = await proxyToTelephonyAsUser(req, '/anything');
        expect(res.status).toBe(504);
    });
});

describe('proxyToTelephonyAsSystem', () => {
    it('attaches Bearer SYSTEM_AUTH_TOKEN', async () => {
        const fn = mockFetch({
            body: '<Response></Response>',
            contentType: 'text/xml',
        });

        const req = new NextRequest('http://localhost/api/v1/webhooks/sip', {
            method: 'POST',
            body: 'To=sip%3Abrad%40voxpop.com',
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
        });
        const res = await proxyToTelephonyAsSystem(req, '/webhooks/sip');
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toBe('text/xml');

        const [url, init] = fn.mock.calls[0];
        expect(url).toBe(`${TELEPHONY_BASE}/webhooks/sip`);
        expect((init as RequestInit).headers).toMatchObject({
            authorization: `Bearer ${SYSTEM_TOKEN}`,
        });
    });

    it('returns 500 when SYSTEM_AUTH_TOKEN is unset', async () => {
        delete process.env.SYSTEM_AUTH_TOKEN;
        const req = new NextRequest('http://localhost/anything', { method: 'POST' });
        const res = await proxyToTelephonyAsSystem(req, '/anything');
        expect(res.status).toBe(500);
    });

    it('preserves the upstream response body verbatim', async () => {
        mockFetch({ body: '<Response><Say>hi</Say></Response>', contentType: 'text/xml' });
        const req = new NextRequest('http://localhost/anything', { method: 'POST' });
        const res = await proxyToTelephonyAsSystem(req, '/anything');
        const text = await res.text();
        expect(text).toBe('<Response><Say>hi</Say></Response>');
    });
});
