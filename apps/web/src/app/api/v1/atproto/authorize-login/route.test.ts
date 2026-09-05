import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextResponse } from 'next/server';
import { createTestRequest, MOCK_RATE_LIMITS } from '@/test/api-helpers';

/**
 * Tests for `POST /api/v1/atproto/authorize-login`.
 *
 * The focus is the `state` payload, because that is the only thing this route
 * decides: it is what the callback later dispatches on, and for the mobile flow
 * it is what carries the handoff verifier.
 */

vi.mock('server-only', () => ({}));
vi.mock('@vox-pop/bff-client/rate-limit', () => ({
    rateLimit: vi.fn(),
    RATE_LIMITS: MOCK_RATE_LIMITS,
}));

const MOBILE_REDIRECT_URI = 'http://127.0.0.1:3000/api/v1/atproto/callback/mobile';

const mockAuthorize = vi.fn();
vi.mock('@/lib/atproto/client', () => ({
    getAtprotoOAuthClient: () => ({ authorize: mockAuthorize }),
    atprotoMobileRedirectUri: () => MOBILE_REDIRECT_URI,
    resolveAtprotoBaseUrl: () => 'https://voxpop.app',
}));

import { rateLimit, RATE_LIMITS } from '@vox-pop/bff-client/rate-limit';
import { POST } from './route';

const VERIFIER = 'aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5bC7dE9f';

function request(body: unknown) {
    return createTestRequest('/api/v1/atproto/authorize-login', { method: 'POST', body });
}

/** The options object the route handed to `client.authorize`. */
function capturedOptions(): Record<string, unknown> {
    const [, options] = mockAuthorize.mock.calls[0];
    return options as Record<string, unknown>;
}

/** Decode the `state` the route handed to `client.authorize`. */
function capturedState(): Record<string, unknown> {
    return JSON.parse(Buffer.from(capturedOptions().state as string, 'base64url').toString());
}

describe('POST /api/v1/atproto/authorize-login', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(rateLimit).mockResolvedValue(null);
        mockAuthorize.mockResolvedValue(new URL('https://bsky.social/oauth/authorize?x=1'));
    });

    it('applies RATE_LIMITS.auth', async () => {
        const req = request({ handle: 'brad.bsky.social' });
        await POST(req);
        expect(rateLimit).toHaveBeenCalledWith(req, RATE_LIMITS.auth);
    });

    it('returns the authorization URL', async () => {
        const res = await POST(request({ handle: 'brad.bsky.social' }));

        expect(res.status).toBe(200);
        expect(await res.json()).toMatchObject({
            data: { url: 'https://bsky.social/oauth/authorize?x=1' },
        });
    });

    it("encodes mode 'login' for the web flow, with a nonce", async () => {
        const res = await POST(request({ handle: 'brad.bsky.social' }));

        const state = capturedState() as { mode: string; handle: string; nonce: string };
        expect(state.mode).toBe('login');
        expect(state.handle).toBe('brad.bsky.social');

        // The nonce binds the callback to this browser. It has to be in BOTH
        // places — the appState the callback reads back, and an HttpOnly cookie
        // only the initiating browser holds — or there is no binding at all.
        // Asserted off the wire rather than through `NextResponse.cookies`,
        // because the flag values are what the browser actually acts on.
        const setCookie = res.headers.get('set-cookie') ?? '';
        expect(setCookie).toContain(`vp_atproto_nonce=${state.nonce}`);
        expect(state.nonce.length).toBeGreaterThanOrEqual(32);
        expect(setCookie).toMatch(/HttpOnly/i);
        // `Lax`, never `Strict`: the callback arrives as a top-level cross-site
        // redirect from the user's PDS, which `Strict` would withhold it on.
        expect(setCookie).toMatch(/SameSite=Lax/i);
    });

    it('mints a different nonce every time', async () => {
        const first = await POST(request({ handle: 'brad.bsky.social' }));
        const second = await POST(request({ handle: 'brad.bsky.social' }));

        expect(first.headers.get('set-cookie')).not.toBe(second.headers.get('set-cookie'));
    });

    it('sets no nonce for the mobile flow, which is bound by its verifier instead', async () => {
        // The app authorizes from its own fetch client and completes in an
        // in-app browser — two cookie jars, so a cookie written here would
        // simply not be present at the callback. `verifier` is that flow's
        // binding, and it has to be presented again to redeem the handoff code.
        const res = await POST(
            request({ handle: 'brad.bsky.social', client: 'mobile', verifier: VERIFIER }),
        );

        expect(res.headers.get('set-cookie') ?? '').not.toContain('vp_atproto_nonce');
    });

    it("encodes mode 'login-mobile' with the verifier when client is mobile", async () => {
        await POST(request({ handle: 'brad.bsky.social', client: 'mobile', verifier: VERIFIER }));

        expect(capturedState()).toEqual({
            mode: 'login-mobile',
            handle: 'brad.bsky.social',
            verifier: VERIFIER,
        });
    });

    it('authorizes the mobile flow against the mobile redirect URI', async () => {
        await POST(request({ handle: 'brad.bsky.social', client: 'mobile', verifier: VERIFIER }));

        expect(capturedOptions().redirect_uri).toBe(MOBILE_REDIRECT_URI);
    });

    it('leaves redirect_uri unset for the web flow', async () => {
        // Unset, not merely different: the library falls back to
        // `redirect_uris[0]`, so passing nothing is what keeps the browser flow
        // on the path it already shipped with.
        await POST(request({ handle: 'brad.bsky.social' }));

        expect(capturedOptions()).not.toHaveProperty('redirect_uri');
    });

    it('never leaks the verifier into the web flow state', async () => {
        // A caller can pass a verifier without `client: 'mobile'`; it must be
        // ignored rather than silently ride along into a cookie-based login.
        await POST(request({ handle: 'brad.bsky.social', verifier: VERIFIER }));

        expect(capturedState()).not.toHaveProperty('verifier');
    });

    it('400s a mobile flow with no verifier — the exchange could never complete', async () => {
        const res = await POST(request({ handle: 'brad.bsky.social', client: 'mobile' }));

        expect(res.status).toBe(400);
        expect(mockAuthorize).not.toHaveBeenCalled();
    });

    it('400s a short verifier', async () => {
        const res = await POST(
            request({ handle: 'brad.bsky.social', client: 'mobile', verifier: 'short' }),
        );

        expect(res.status).toBe(400);
        expect(mockAuthorize).not.toHaveBeenCalled();
    });

    it('400s a missing handle', async () => {
        const res = await POST(request({}));
        expect(res.status).toBe(400);
    });

    it('502s when the PDS lookup fails', async () => {
        mockAuthorize.mockRejectedValue(new Error('state store PUT failed: 503'));

        const res = await POST(request({ handle: 'nope.bsky.social' }));

        expect(res.status).toBe(502);
    });

    // An unresolvable handle is a typo, not an upstream outage. It used to
    // share the 502 above, so the browser console read like Bluesky was down
    // and the widget told the user to retry the exact thing that just failed.
    it('400s an unresolvable handle, and names it', async () => {
        mockAuthorize.mockRejectedValue(
            new Error('Failed to resolve identity: nope.bsky.social'),
        );

        const res = await POST(request({ handle: 'nope.bsky.social' }));

        expect(res.status).toBe(400);
        const body = await res.json();
        expect(body.error.code).toBe('handle-not-found');
        expect(body.error.message).toContain('nope.bsky.social');
    });

    // The real-world case: `bsky.app` is the website you visit, `bsky.social`
    // is what handles end in. Typing the former is the most common way to fail
    // this call, so the response names the correction rather than saying
    // "check the spelling" about a handle that looks perfectly well-formed.
    it('suggests .bsky.social when the handle ends in .bsky.app', async () => {
        mockAuthorize.mockRejectedValue(
            new Error('Failed to resolve identity: bbthorson.bsky.app'),
        );

        const res = await POST(request({ handle: 'bbthorson.bsky.app' }));

        expect(res.status).toBe(400);
        const body = await res.json();
        expect(body.error.message).toContain('bbthorson.bsky.social');
    });

    it('returns the rate-limit response without starting a flow', async () => {
        vi.mocked(rateLimit).mockResolvedValue(
            NextResponse.json({ error: 'Too many requests' }, { status: 429 }),
        );

        const res = await POST(request({ handle: 'brad.bsky.social' }));

        expect(res.status).toBe(429);
        expect(mockAuthorize).not.toHaveBeenCalled();
    });
});
