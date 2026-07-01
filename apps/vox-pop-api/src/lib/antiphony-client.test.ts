import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Hono } from 'hono';
import { requestId } from '../middleware/request-id.js';
import { proxyGetToAntiphony, antiphonyBaseUrl, type ProxyOptions } from './antiphony-client.js';

/**
 * Unit tests for the Antiphony HTTP client / proxy helper. Drives the helper
 * through a tiny Hono app (so it gets a real `Context`) with `fetch` stubbed.
 */

process.env.LOG_LEVEL = 'silent';

function mkApp(upstreamPath: string, opts?: ProxyOptions) {
    const a = new Hono();
    a.use('*', requestId());
    a.get('/t/:x', (c) => proxyGetToAntiphony(c, upstreamPath, opts));
    return a;
}

function jsonUpstream(body: unknown, status = 200) {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
    });
}

describe('antiphonyBaseUrl', () => {
    const original = process.env.ANTIPHONY_API_BASE_URL;
    afterEach(() => {
        if (original === undefined) delete process.env.ANTIPHONY_API_BASE_URL;
        else process.env.ANTIPHONY_API_BASE_URL = original;
    });

    it('uses ANTIPHONY_API_BASE_URL and strips trailing slashes', () => {
        process.env.ANTIPHONY_API_BASE_URL = 'https://api.antiphony.dev/';
        expect(antiphonyBaseUrl()).toBe('https://api.antiphony.dev');
    });

    it('falls back to the local core-api port when unset', () => {
        delete process.env.ANTIPHONY_API_BASE_URL;
        expect(antiphonyBaseUrl()).toBe('http://localhost:8090');
    });
});

describe('proxyGetToAntiphony', () => {
    beforeEach(() => {
        process.env.ANTIPHONY_API_BASE_URL = 'https://api.test';
    });
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('relays the upstream envelope + status verbatim', async () => {
        const fetchMock = vi.fn().mockResolvedValue(jsonUpstream({ success: true, data: { ok: 1 } }));
        vi.stubGlobal('fetch', fetchMock);

        const res = await mkApp('/api/v1/organizations/slug/acme/profile').request('/t/acme');

        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ success: true, data: { ok: 1 } });
        expect(fetchMock).toHaveBeenCalledWith(
            'https://api.test/api/v1/organizations/slug/acme/profile',
            expect.objectContaining({ method: 'GET' }),
        );
    });

    it('relays a non-2xx status (e.g. 404) verbatim', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
            jsonUpstream({ success: false, error: { message: 'nope' } }, 404),
        ));
        const res = await mkApp('/api/v1/organizations/slug/ghost/profile').request('/t/ghost');
        expect(res.status).toBe(404);
        expect((await res.json()).error.message).toBe('nope');
    });

    it('forwards Authorization + query string when requested', async () => {
        const fetchMock = vi.fn().mockResolvedValue(jsonUpstream({ success: true, data: [] }));
        vi.stubGlobal('fetch', fetchMock);

        await mkApp('/api/v1/organizations/org-1/prompts', { forwardAuth: true, forwardQuery: true }).request(
            '/t/org-1?limit=3&publicOnly=true',
            { headers: { authorization: 'Bearer tok' } },
        );

        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://api.test/api/v1/organizations/org-1/prompts?limit=3&publicOnly=true');
        expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
        expect((init.headers as Record<string, string>)['X-Request-ID']).toBeTruthy();
    });

    it('does NOT forward Authorization or query by default', async () => {
        const fetchMock = vi.fn().mockResolvedValue(jsonUpstream({ success: true, data: null }));
        vi.stubGlobal('fetch', fetchMock);

        await mkApp('/api/v1/organizations/slug/acme/profile').request('/t/acme?leak=1', {
            headers: { authorization: 'Bearer secret' },
        });

        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://api.test/api/v1/organizations/slug/acme/profile');
        expect((init.headers as Record<string, string>).Authorization).toBeUndefined();
    });

    it('returns 502 when the upstream fetch throws', async () => {
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('ECONNREFUSED')));
        const res = await mkApp('/api/v1/organizations/slug/acme/profile').request('/t/acme');
        expect(res.status).toBe(502);
        expect((await res.json()).success).toBe(false);
    });

    it('returns 502 when the upstream returns non-JSON', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
            new Response('<html>bad gateway</html>', { status: 502, headers: { 'content-type': 'text/html' } }),
        ));
        const res = await mkApp('/api/v1/organizations/slug/acme/profile').request('/t/acme');
        expect(res.status).toBe(502);
        expect((await res.json()).success).toBe(false);
    });
});
