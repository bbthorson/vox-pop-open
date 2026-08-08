// @vitest-environment node
//
// Signs real JWTs so the expiry arithmetic is exercised rather than mocked;
// jsdom's `Uint8Array` breaks jose's signing path (see the same note in
// `packages/web-api/session-verifier.test.ts`).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { SignJWT, generateKeyPair } from 'jose';

/**
 * Middleware session refresh (identity phase 2).
 *
 * The session JWT lives 15 minutes, so without this the user would be bounced
 * to /login four times an hour. Middleware is the only place in a Next.js
 * request that can both read the incoming credential and set the outgoing one —
 * Server Components cannot write cookies.
 *
 * Two behaviours carry the weight, and both are about *not* refreshing:
 * refreshing on every request in a navigation would spend several refresh
 * tokens at once and trip the BFF's reuse detection, and refreshing a token
 * with plenty of life left is pure latency.
 */

const refreshServerSession = vi.fn();

type MockResponse = {
    cookies: {
        set(name: string, value: string, opts?: Record<string, unknown>): void;
        delete(name: string): void;
    };
};

vi.mock('@/lib/auth/server-login', () => ({
    refreshServerSession,
    BROWSER_TOKEN_COOKIE_NAME: 'vp_browser_token',
    attachRefreshedCookies: (
        response: MockResponse,
        pair: { sessionJwt: string; refreshToken: string; browserToken?: string },
        _isSecure: boolean,
        currentBrowserToken?: string,
    ) => {
        response.cookies.set('__session', pair.sessionJwt, { httpOnly: true, path: '/' });
        response.cookies.set('vp_refresh', pair.refreshToken, { httpOnly: true, path: '/' });
        const browserToken = pair.browserToken ?? currentBrowserToken;
        if (browserToken) {
            response.cookies.set('vp_browser_token', browserToken, {
                httpOnly: false,
                path: '/',
            });
        }
        return response;
    },
    clearLoginCookies: (response: MockResponse) => {
        response.cookies.delete('__session');
        response.cookies.delete('vp_refresh');
        response.cookies.delete('vp_browser_token');
        return response;
    },
}));

const { middleware } = await import('./middleware');

const { privateKey } = await generateKeyPair('EdDSA', { extractable: true });

/** A session JWT expiring `secondsFromNow` from now. Signature is never checked here. */
async function sessionJwt(secondsFromNow: number): Promise<string> {
    return new SignJWT({})
        .setProtectedHeader({ alg: 'EdDSA', typ: 'JWT' })
        .setSubject('uid-1')
        .setIssuedAt()
        .setExpirationTime(Math.floor(Date.now() / 1000) + secondsFromNow)
        .sign(privateKey);
}

type Cookies = Record<string, string>;

function request(
    path: string,
    cookies: Cookies = {},
    headers: Record<string, string> = { 'sec-fetch-dest': 'document' },
): NextRequest {
    const req = new NextRequest(`https://inbox.example.test${path}`, { headers });
    for (const [name, value] of Object.entries(cookies)) req.cookies.set(name, value);
    return req;
}

const freshPair = {
    sessionJwt: 'new-session-jwt',
    sessionExpiresAt: new Date(Date.now() + 900_000).toISOString(),
    refreshToken: 'vpr_new',
    refreshExpiresAt: new Date(Date.now() + 432_000_000).toISOString(),
};

beforeEach(() => {
    refreshServerSession.mockReset();
    refreshServerSession.mockResolvedValue(freshPair);
});

describe('protected routes', () => {
    it('redirects to /login when no credential is present', async () => {
        const res = await middleware(request('/settings'));

        expect(res.status).toBe(307);
        expect(res.headers.get('location')).toContain('/login?redirect=%2Fsettings');
        expect(refreshServerSession).not.toHaveBeenCalled();
    });

    it('lets a fresh session through untouched', async () => {
        const res = await middleware(request('/settings', { __session: await sessionJwt(900) }));

        expect(res.status).toBe(200);
        // 15 minutes of life left: refreshing here would be pure latency.
        expect(refreshServerSession).not.toHaveBeenCalled();
        expect(res.cookies.get('__session')).toBeUndefined();
    });

    it('does not bounce an RSC fetch whose short-lived JWT has lapsed', async () => {
        // The refresh cookie counts as a credential. Redirecting soft
        // navigations to /login purely because the 15-minute token expired
        // would break the app for a user whose session is perfectly alive.
        const res = await middleware(
            request('/settings', { vp_refresh: 'vpr_live' }, { rsc: '1' }),
        );

        expect(res.status).toBe(200);
    });
});

describe('refresh', () => {
    it('refreshes when the JWT is inside the 5-minute threshold', async () => {
        const res = await middleware(
            request('/', {
                __session: await sessionJwt(120),
                vp_refresh: 'vpr_old',
                vp_browser_token: 'vps_live',
            }),
        );

        expect(refreshServerSession).toHaveBeenCalledWith('vpr_old', {
            mintBrowserSession: false,
        });
        expect(res.cookies.get('__session')?.value).toBe('new-session-jwt');
        expect(res.cookies.get('vp_refresh')?.value).toBe('vpr_new');
    });

    it('refreshes when the JWT has already expired but the refresh token remains', async () => {
        const res = await middleware(
            request('/', { __session: await sessionJwt(-60), vp_refresh: 'vpr_old' }),
        );

        expect(refreshServerSession).toHaveBeenCalledOnce();
        expect(res.cookies.get('__session')?.value).toBe('new-session-jwt');
    });

    it('refreshes when the session cookie is gone entirely', async () => {
        const res = await middleware(request('/', { vp_refresh: 'vpr_old' }));

        expect(refreshServerSession).toHaveBeenCalledOnce();
        expect(res.cookies.get('__session')?.value).toBe('new-session-jwt');
    });

    it('refreshes a corrupt session cookie rather than trusting it', async () => {
        await middleware(request('/', { __session: 'not-a-jwt', vp_refresh: 'vpr_old' }));

        expect(refreshServerSession).toHaveBeenCalledOnce();
    });

    it('does nothing without a refresh cookie, however stale the session', async () => {
        const res = await middleware(request('/', { __session: await sessionJwt(-60) }));

        expect(refreshServerSession).not.toHaveBeenCalled();
        expect(res.status).toBe(200);
    });

    it('clears every cookie when the refresh token is rejected', async () => {
        // Expired, unknown, or replayed. Leaving the cookies in place would
        // loop the user on a credential that can never work again.
        refreshServerSession.mockResolvedValueOnce(null);

        const res = await middleware(
            request('/', { __session: await sessionJwt(-60), vp_refresh: 'vpr_dead' }),
        );

        expect(res.cookies.get('__session')?.value).toBe('');
        expect(res.cookies.get('vp_refresh')?.value).toBe('');
        expect(res.cookies.get('vp_browser_token')?.value).toBe('');
    });

    describe('keeps the browser token alive alongside the session', () => {
        // Regression: every login cookie carries the same 5-day maxAge, but
        // only the two HttpOnly ones were re-set on refresh. A creator using
        // the app daily slid `__session` and `vp_refresh` forward forever while
        // `vp_browser_token` kept its original login+5d expiry and silently
        // vanished — RSC fully authenticated, every browser API call anonymous.

        it('carries the existing browser token forward on a refresh', async () => {
            const res = await middleware(
                request('/', {
                    __session: await sessionJwt(-60),
                    vp_refresh: 'vpr_old',
                    vp_browser_token: 'vps_live',
                }),
            );

            // Same value, new expiry — no mint, so no orphaned session record.
            expect(res.cookies.get('vp_browser_token')?.value).toBe('vps_live');
            expect(refreshServerSession).toHaveBeenCalledWith('vpr_old', {
                mintBrowserSession: false,
            });
        });

        it('refreshes to re-mint when the browser token is gone, even on a fresh JWT', async () => {
            // The 30-day `vps_` record can expire under a session the sliding
            // refresh chain keeps alive, and the adapter deletes the cookie
            // itself after a 401. Either way the JWT is untouched, so expiry
            // alone would never trigger recovery.
            refreshServerSession.mockResolvedValueOnce({
                ...freshPair,
                browserToken: 'vps_reminted',
            });

            const res = await middleware(
                request('/', { __session: await sessionJwt(900), vp_refresh: 'vpr_old' }),
            );

            expect(refreshServerSession).toHaveBeenCalledWith('vpr_old', {
                mintBrowserSession: true,
            });
            expect(res.cookies.get('vp_browser_token')?.value).toBe('vps_reminted');
        });
    });

    describe('is restricted to document navigations', () => {
        it.each([
            ['an RSC payload fetch', { rsc: '1', 'sec-fetch-dest': 'empty' }],
            ['a router prefetch', { 'next-router-prefetch': '1', 'sec-fetch-dest': 'empty' }],
            ['a subresource', { 'sec-fetch-dest': 'image' }],
            ['a request with no sec-fetch-dest', {}],
        ])('skips refresh for %s', async (_label, headers) => {
            // Next fires several requests per navigation. Refreshing on all of
            // them spends several refresh tokens concurrently, which the BFF's
            // reuse detection is built to treat as theft.
            await middleware(
                request('/', { __session: await sessionJwt(-60), vp_refresh: 'vpr_old' }, headers),
            );

            expect(refreshServerSession).not.toHaveBeenCalled();
        });

        it('refreshes exactly once for a document request', async () => {
            await middleware(
                request('/', { __session: await sessionJwt(60), vp_refresh: 'vpr_old' }),
            );

            expect(refreshServerSession).toHaveBeenCalledTimes(1);
        });
    });
});

describe('unprotected routes', () => {
    it.each(['/login', '/api/v1/auth/session', '/_next/static/chunk.js'])(
        'never refreshes on %s',
        async (path) => {
            await middleware(request(path, { vp_refresh: 'vpr_old' }));

            expect(refreshServerSession).not.toHaveBeenCalled();
        },
    );

    it('still denies framing on public routes', async () => {
        const res = await middleware(request('/login'));

        expect(res.headers.get('X-Frame-Options')).toBe('DENY');
    });

    it('denies framing on a refreshed response too', async () => {
        const res = await middleware(request('/', { vp_refresh: 'vpr_old' }));

        expect(res.headers.get('X-Frame-Options')).toBe('DENY');
    });
});
