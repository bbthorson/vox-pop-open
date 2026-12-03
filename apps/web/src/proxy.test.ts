// @vitest-environment node
//
// Signs real JWTs so the expiry arithmetic is exercised rather than mocked;
// jsdom's `Uint8Array` breaks jose's signing path (see the same note in
// `packages/bff-client/session-verifier.test.ts`).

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

// The cookie helpers are stubbed, so nothing here can prove what they WRITE —
// only which of them middleware reaches for and when. The real shapes are
// asserted against the real implementation in
// `app/api/v1/atproto/callback/route.test.ts`, which does not mock this module.
// Keep these stubs faithful to it: a mock that drifts turns every assertion
// below into a test of itself.
vi.mock('@/lib/auth/server-login', () => ({
    refreshServerSession,
    attachRefreshedCookies: (
        response: MockResponse,
        pair: { accessToken: string; refreshToken?: string },
        _isSecure: boolean,
    ) => {
        response.cookies.set('__session', pair.accessToken, { httpOnly: false, path: '/' });
        if (pair.refreshToken) {
            response.cookies.set('vp_refresh', pair.refreshToken, { httpOnly: true, path: '/' });
        }
        return response;
    },
    clearLoginCookies: (response: MockResponse) => {
        response.cookies.delete('__session');
        response.cookies.delete('vp_refresh');
        return response;
    },
}));

const { proxy } = await import('./proxy');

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
    host = 'inbox.example.test',
): NextRequest {
    // The `Host` header, not just the URL authority: `routeAdminHost` reads the
    // header, which is what a proxy in front of the Worker actually sets.
    const req = new NextRequest(`https://${host}${path}`, { headers: { host, ...headers } });
    for (const [name, value] of Object.entries(cookies)) req.cookies.set(name, value);
    return req;
}

const freshPair = {
    accessToken: 'new-session-jwt',
    accessExpiresAt: new Date(Date.now() + 900_000).toISOString(),
    refreshToken: 'vpr_new',
    refreshExpiresAt: new Date(Date.now() + 432_000_000).toISOString(),
    audience: 'creator',
};

beforeEach(() => {
    refreshServerSession.mockReset();
    refreshServerSession.mockResolvedValue({ ok: true, pair: freshPair });
});

describe('protected routes', () => {
    it('redirects to /login when no credential is present', async () => {
        const res = await proxy(request('/settings'));

        expect(res.status).toBe(307);
        expect(res.headers.get('location')).toContain('/login?redirect=%2Fsettings');
        expect(refreshServerSession).not.toHaveBeenCalled();
    });

    it('lets a fresh session through untouched', async () => {
        const res = await proxy(request('/settings', { __session: await sessionJwt(900) }));

        expect(res.status).toBe(200);
        // 15 minutes of life left: refreshing here would be pure latency.
        expect(refreshServerSession).not.toHaveBeenCalled();
        expect(res.cookies.get('__session')).toBeUndefined();
    });

    it('does not bounce an RSC fetch whose short-lived JWT has lapsed', async () => {
        // The refresh cookie counts as a credential. Redirecting soft
        // navigations to /login purely because the 15-minute token expired
        // would break the app for a user whose session is perfectly alive.
        const res = await proxy(
            request('/settings', { vp_refresh: 'vpr_live' }, { rsc: '1' }),
        );

        expect(res.status).toBe(200);
    });
});

describe('refresh', () => {
    it('refreshes when the JWT is inside the 5-minute threshold', async () => {
        const res = await proxy(
            request('/', { __session: await sessionJwt(120), vp_refresh: 'vpr_old' }),
        );

        expect(refreshServerSession).toHaveBeenCalledWith('vpr_old');
        expect(res.cookies.get('__session')?.value).toBe('new-session-jwt');
        expect(res.cookies.get('vp_refresh')?.value).toBe('vpr_new');
    });

    it('refreshes when the JWT has already expired but the refresh token remains', async () => {
        const res = await proxy(
            request('/', { __session: await sessionJwt(-60), vp_refresh: 'vpr_old' }),
        );

        expect(refreshServerSession).toHaveBeenCalledOnce();
        expect(res.cookies.get('__session')?.value).toBe('new-session-jwt');
    });

    it('refreshes when the session cookie is gone entirely', async () => {
        const res = await proxy(request('/', { vp_refresh: 'vpr_old' }));

        expect(refreshServerSession).toHaveBeenCalledOnce();
        expect(res.cookies.get('__session')?.value).toBe('new-session-jwt');
    });

    it('refreshes a corrupt session cookie rather than trusting it', async () => {
        await proxy(request('/', { __session: 'not-a-jwt', vp_refresh: 'vpr_old' }));

        expect(refreshServerSession).toHaveBeenCalledOnce();
    });

    it('signs out a stale session with no refresh cookie', async () => {
        // Regression: this used to fall through and render. `__session` carries
        // a 5-day maxAge around a 15-minute token, so the old presence check
        // called a long-dead JWT a credential, passed the request to a render
        // that always failed verification, and redirected to /login — where the
        // still-live `vp_browser_token` sent the user straight back here.
        const res = await proxy(request('/', { __session: await sessionJwt(-60) }));

        expect(refreshServerSession).not.toHaveBeenCalled();
        expect(res.status).toBe(307);
        expect(res.headers.get('location')).toContain('/login');
    });

    it('clears every cookie when the refresh token is rejected', async () => {
        // Expired, unknown, or replayed. Leaving the cookies in place would
        // loop the user on a credential that can never work again.
        refreshServerSession.mockResolvedValueOnce({ ok: false, reason: 'rejected' });

        const res = await proxy(
            request('/', { __session: await sessionJwt(-60), vp_refresh: 'vpr_dead' }),
        );

        // On the redirect itself, not on a `next()` whose Set-Cookie headers
        // have to survive a render that redirects on its own.
        expect(res.status).toBe(307);
        expect(res.cookies.get('__session')?.value).toBe('');
        expect(res.cookies.get('vp_refresh')?.value).toBe('');
    });

    it('preserves cookies and does not redirect when refresh fails transiently', async () => {
        refreshServerSession.mockResolvedValueOnce({ ok: false, reason: 'transient' });

        const res = await proxy(
            request('/', { __session: await sessionJwt(-60), vp_refresh: 'vpr_live' }),
        );

        expect(res.status).toBe(200);
        expect(res.cookies.get('__session')).toBeUndefined();
        expect(res.cookies.get('vp_refresh')).toBeUndefined();
    });

    it('silently refreshes expired sessions on /inbox', async () => {
        const res = await proxy(
            request('/inbox', { __session: await sessionJwt(-60), vp_refresh: 'vpr_old' }),
        );

        expect(res.status).toBe(200);
        expect(refreshServerSession).toHaveBeenCalledWith('vpr_old');
        expect(res.cookies.get('__session')?.value).toBe('new-session-jwt');
    });

    describe('writes the refreshed token, never the stale one', () => {
        // Regression, in two directions, from when this was three cookies with
        // one value between them. First: every login cookie carried the same
        // 5-day maxAge but only the two HttpOnly ones were re-set on refresh, so
        // a creator using the app daily slid `__session` and `vp_refresh`
        // forward forever while `vp_browser_token` kept its original login+5d
        // expiry and silently vanished — RSC fully authenticated, every browser
        // API call anonymous. Then, once that cookie held the JWT: carrying the
        // OLD value forward would stamp a fresh 5-day maxAge onto a token
        // expiring in seconds, the same half-signed-in failure but invisible.
        //
        // Collapse phase 4 leaves one cookie, which cannot desynchronise from
        // itself. This pins the remaining half of the rule.

        it('rewrites the session cookie with the refreshed access token', async () => {
            const res = await proxy(
                request('/', { __session: await sessionJwt(-60), vp_refresh: 'vpr_old' }),
            );

            expect(res.cookies.get('__session')?.value).toBe('new-session-jwt');
            expect(res.cookies.get('vp_refresh')?.value).toBe('vpr_new');
            expect(refreshServerSession).toHaveBeenCalledWith('vpr_old');
        });
    });

    it('shows the refreshed JWT to the render that triggered it', async () => {
        // Without this the render reads the old cookie off the request while
        // the new one rides out on the response, so a returning user gets
        // bounced to /login once despite a successful refresh — and that bounce
        // is what handed a signed-in-looking browser to the page that
        // disagreed about what signed-in means.
        const forwarded: string[] = [];
        const req = request('/', { __session: await sessionJwt(-60), vp_refresh: 'vpr_old' });

        await proxy(req);
        forwarded.push(req.headers.get('cookie') ?? '');

        expect(forwarded[0]).toContain('__session=new-session-jwt');
        expect(forwarded[0]).toContain('vp_refresh=vpr_new');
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
            await proxy(
                request('/', { __session: await sessionJwt(-60), vp_refresh: 'vpr_old' }, headers),
            );

            expect(refreshServerSession).not.toHaveBeenCalled();
        });

        it('refreshes exactly once for a document request', async () => {
            await proxy(
                request('/', { __session: await sessionJwt(60), vp_refresh: 'vpr_old' }),
            );

            expect(refreshServerSession).toHaveBeenCalledTimes(1);
        });
    });
});

describe('the /login ⇄ / redirect loop', () => {
    // `/` gated on the 15-minute `__session` JWT; `/login` gated on
    // `vp_browser_token`, whose server-side record lived 30 days. Whenever the
    // browser token outlived the refresh chain the two disagreed, and the
    // disagreement was a closed cycle with no iteration counter in it:
    // / → /login → / → … until the user cleared cookies by hand.
    //
    // Collapse phase 4 removed the second cookie, so the two ends cannot read
    // different credentials any more. These tests are kept, and are not
    // redundant: what they pin is that a *dead* credential is cleared rather
    // than left to be re-read, which is still the mechanism by which a bad state
    // self-heals instead of repeating.

    const deadState = { __session: 'not-a-jwt' };

    it('clears the dead credential when bouncing off a protected route', async () => {
        const res = await proxy(request('/', deadState));

        expect(res.status).toBe(307);
        // Cleared on the redirect itself. Bouncing to /login while leaving a
        // credential the widget might read is the instruction "go to /login and
        // come straight back".
        expect(res.cookies.get('__session')?.value).toBe('');
    });

    it('clears a leftover credential on /login itself', async () => {
        const res = await proxy(request('/login', deadState));

        expect(res.status).toBe(200);
        expect(res.cookies.get('__session')?.value).toBe('');
    });

    it('leaves a renewable session alone on /login', async () => {
        // An expired JWT with a live refresh token is a signed-in user, not a
        // loop. The widget bounces them to `/`, which refreshes in place.
        const res = await proxy(
            request('/login', { __session: await sessionJwt(-60), vp_refresh: 'vpr_live' }),
        );

        expect(res.cookies.get('vp_refresh')).toBeUndefined();
        expect(refreshServerSession).not.toHaveBeenCalled();
    });

    it('sets no cookies for a genuinely signed-out visitor', async () => {
        const res = await proxy(request('/login'));

        expect(res.cookies.get('__session')).toBeUndefined();
        expect(res.cookies.get('vp_refresh')).toBeUndefined();
    });
});

describe('unprotected routes', () => {
    it.each(['/login', '/api/v1/auth/session', '/_next/static/chunk.js'])(
        'never refreshes on %s',
        async (path) => {
            await proxy(request(path, { vp_refresh: 'vpr_old' }));

            expect(refreshServerSession).not.toHaveBeenCalled();
        },
    );

    it('still denies framing on public routes', async () => {
        const res = await proxy(request('/login'));

        expect(res.headers.get('X-Frame-Options')).toBe('DENY');
    });

    it('denies framing on a refreshed response too', async () => {
        const res = await proxy(request('/', { vp_refresh: 'vpr_old' }));

        expect(res.headers.get('X-Frame-Options')).toBe('DENY');
    });
});

describe('the admin console hostname binding', () => {
    const ADMIN_HOST = 'admin.example.test';

    describe('before the split — ADMIN_HOST unset', () => {
        beforeEach(() => {
            vi.stubEnv('ADMIN_HOST', undefined);
        });

        it('serves /admin on the inbox host', async () => {
            // The interim the spec sanctions: the console lives at /admin until
            // it gets its own hostname. Moving it is a DNS record plus this env
            // var, not a rewrite of the route group.
            const res = await proxy(request('/admin'));
            expect(res.status).toBe(200);
        });

        it('does not bounce a signed-out visitor to /login', async () => {
            // /admin is deliberately NOT in PROTECTED_PREFIXES. A redirect to
            // /login would confirm that /admin is a real, gated route — exactly
            // what requireAdmin()'s 404 posture exists to conceal. The layout's
            // own gate renders a 404 page instead.
            const res = await proxy(request('/admin'));
            expect(res.status).toBe(200);
            expect(res.headers.get('location')).toBeNull();
        });
    });

    describe('after the split — ADMIN_HOST set', () => {
        beforeEach(() => {
            vi.stubEnv('ADMIN_HOST', ADMIN_HOST);
        });

        it('404s /admin on the inbox host', async () => {
            // The path prefix must stop working the moment the hostname exists,
            // or the cookie isolation the move buys is one bookmark away from
            // being bypassed.
            const res = await proxy(request('/admin', {}, undefined, 'inbox.example.test'));
            expect(res.status).toBe(404);
        });

        it('404s a nested /admin path on the inbox host', async () => {
            const res = await proxy(
                request('/admin/users', {}, undefined, 'inbox.example.test'),
            );
            expect(res.status).toBe(404);
        });

        it('leaves non-admin paths on the inbox host alone', async () => {
            const res = await proxy(request('/', {}, undefined, 'inbox.example.test'));
            expect(res.status).not.toBe(404);
        });

        it('rewrites the admin host root onto the (admin) group', async () => {
            const res = await proxy(request('/', {}, undefined, ADMIN_HOST));
            expect(res.headers.get('x-middleware-rewrite')).toContain('/admin');
        });

        it('rewrites a nested admin-host path', async () => {
            const res = await proxy(request('/users', {}, undefined, ADMIN_HOST));
            expect(res.headers.get('x-middleware-rewrite')).toContain('/admin/users');
        });

        it('does not rewrite static assets or API routes on the admin host', async () => {
            // Both are served identically on either host, and rewriting them
            // under /admin would break every asset and same-origin route on the
            // console.
            for (const path of ['/_next/static/chunk.js', '/api/v1/auth/session']) {
                const res = await proxy(request(path, {}, undefined, ADMIN_HOST));
                expect(res.headers.get('x-middleware-rewrite'), path).toBeNull();
            }
        });

        it('is case-insensitive about the Host header', async () => {
            const res = await proxy(request('/', {}, undefined, ADMIN_HOST.toUpperCase()));
            expect(res.headers.get('x-middleware-rewrite')).toContain('/admin');
        });

        it('serves /login on the admin host rather than rewriting it', async () => {
            // The console's only door. Its layout answers notFound() to
            // non-admins rather than bouncing them to a sign-in page (§ 3.5),
            // so the operator navigates here directly — and the ceremony has to
            // run on THIS origin, because session cookies are host-only.
            // Rewritten, it would resolve to a (admin)/admin/login that does
            // not exist.
            const res = await proxy(request('/login', {}, undefined, ADMIN_HOST));
            expect(res.headers.get('x-middleware-rewrite')).toBeNull();
        });

        it('still denies framing on the console', async () => {
            const res = await proxy(request('/', {}, undefined, ADMIN_HOST));
            expect(res.headers.get('X-Frame-Options')).toBe('DENY');
        });
    });
});
