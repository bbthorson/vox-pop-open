// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { APP_CONFIG } from '@vox-pop/bff-client/config/app';
import {
    isResponderReturnPath,
    responderRedirect,
    storeResponderHandoff,
} from './responder-handoff';

describe('isResponderReturnPath', () => {
    it('accepts valid public prompt paths with or without a pending id', () => {
        expect(isResponderReturnPath('/@alice/prompt-123')).toBe(true);
        expect(isResponderReturnPath('/@alice.bsky.social/p_1~2-3?pending=pend_abc-123')).toBe(true);
    });

    it('rejects open redirects, non-strings, traversal, and unexpected query params', () => {
        expect(isResponderReturnPath(null)).toBe(false);
        expect(isResponderReturnPath('https://evil.example/@alice/p1')).toBe(false);
        expect(isResponderReturnPath('//evil.example/@alice/p1')).toBe(false);
        expect(isResponderReturnPath('/dashboard')).toBe(false);
        expect(isResponderReturnPath('/@alice/p1?pending=abc&extra=1')).toBe(false);
        expect(isResponderReturnPath('/@alice/p1#frag')).toBe(false);
    });
});

describe('responderRedirect', () => {
    it('303-redirects to PUBLIC_BASE_URL + returnTo with params in the fragment', () => {
        const res = responderRedirect('/@alice/p1?pending=abc', { code: 'c1', status: 'ok' });
        expect(res.status).toBe(303);
        expect(res.headers.get('location')).toBe(
            `${APP_CONFIG.PUBLIC_BASE_URL}/@alice/p1?pending=abc#code=c1&status=ok`,
        );
    });

    it('falls back to / when returnTo is invalid', () => {
        const res = responderRedirect('https://evil.example/phish', { error: 'denied' });
        expect(res.status).toBe(303);
        expect(res.headers.get('location')).toBe(`${APP_CONFIG.PUBLIC_BASE_URL}/#error=denied`);
    });
});

describe('storeResponderHandoff', () => {
    beforeEach(() => {
        vi.stubEnv('VOXPOP_API_BASE_URL', 'https://api.voxpop.test/');
        vi.stubEnv('SYSTEM_AUTH_TOKEN_WEB', 'test-system-secret-1234567890');
    });

    it('returns misconfig when API base or system token is unset', async () => {
        vi.stubEnv('VOXPOP_API_BASE_URL', undefined);
        expect(await storeResponderHandoff('u-1', 'ver-1')).toEqual({ ok: false, reason: 'misconfig' });
    });

    it('PUTs uid and verifier to the BFF and returns the generated code', async () => {
        const fetchMock = vi.fn(async () => new Response(JSON.stringify({ success: true }), { status: 200 }));
        vi.stubGlobal('fetch', fetchMock);

        const result = await storeResponderHandoff('u-1', 'ver-1');
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.code).toMatch(/^[A-Za-z0-9_-]{40,}$/);

        const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
        expect(url).toBe(`https://api.voxpop.test/api/v1/system/atproto-handoff/responder/${result.code}`);
        expect(init.method).toBe('PUT');
        expect(JSON.parse(String(init.body))).toEqual({ uid: 'u-1', verifier: 'ver-1' });
    });

    it('returns transport on fetch error and upstream_<status> on non-2xx', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network down'); }));
        expect(await storeResponderHandoff('u-1', 'ver-1')).toEqual({ ok: false, reason: 'transport' });

        vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 503 })));
        expect(await storeResponderHandoff('u-1', 'ver-1')).toEqual({ ok: false, reason: 'upstream_503' });
    });
});
