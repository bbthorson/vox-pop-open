// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * These cover the two resolvers `register()` installs into `@vox-pop/bff-client`.
 *
 * The logic used to live inside `packages/bff-client` and was tested there, but it
 * reads `next/headers` — which cannot exist in a package shared with apps/public
 * (Astro on Cloudflare Workers). The read moved into this app; its tests moved
 * with it. The shared package now only tests that whatever token it is handed
 * gets forwarded.
 */

const { mockHeaders, mockCookies } = vi.hoisted(() => ({
    mockHeaders: vi.fn(),
    mockCookies: vi.fn(),
}));
vi.mock('next/headers', () => ({ headers: mockHeaders, cookies: mockCookies }));

const { setRouteResolver, setBearerTokenResolver } = vi.hoisted(() => ({
    setRouteResolver: vi.fn(),
    setBearerTokenResolver: vi.fn(),
}));
vi.mock('@vox-pop/bff-client/server-proxy-timing', () => ({ setRouteResolver }));
vi.mock('@vox-pop/bff-client/server-proxy-http', () => ({ setBearerTokenResolver }));
vi.mock('@vox-pop/bff-client/constants', () => ({ SESSION_COOKIE_NAME: '__session' }));
vi.mock('shared/observability/report-error', () => ({ reportError: vi.fn() }));

import { register } from './instrumentation';

const fakeHeaders = (authValue: string | null = null, pathname: string | null = null) => ({
    get: (name: string) => {
        const lower = name.toLowerCase();
        if (lower === 'authorization') return authValue;
        if (lower === 'x-pathname') return pathname;
        return null;
    },
});

const fakeCookies = (sessionValue: string | null = null) => ({
    get: (name: string) =>
        name === '__session' && sessionValue !== null ? { value: sessionValue } : undefined,
});

/** Run register() and hand back the two resolvers it installed. */
function registered() {
    setRouteResolver.mockClear();
    setBearerTokenResolver.mockClear();
    register();
    return {
        route: setRouteResolver.mock.calls[0][0] as () => Promise<string>,
        bearer: setBearerTokenResolver.mock.calls[0][0] as () => Promise<string | null>,
    };
}

describe('register — bearer token resolver', () => {
    beforeEach(() => {
        mockHeaders.mockReset();
        mockCookies.mockReset();
    });

    it('prefers the Authorization header and strips the Bearer prefix', async () => {
        // The SSR pipeline sets the header. Reading only the cookie here would
        // make the viewer check in fetchViewerProfile find no uid, decide "not
        // the viewer", and silently disable the BFF route for every profile
        // read — a failure that shows up as wrong data, not an error.
        mockHeaders.mockResolvedValue(fakeHeaders('Bearer header-token'));
        mockCookies.mockResolvedValue(fakeCookies('cookie-token'));

        expect(await registered().bearer()).toBe('header-token');
    });

    it('falls back to the session cookie when no Authorization header is set', async () => {
        mockHeaders.mockResolvedValue(fakeHeaders(null));
        mockCookies.mockResolvedValue(fakeCookies('cookie-token'));

        expect(await registered().bearer()).toBe('cookie-token');
    });

    it('returns null when neither is present — an anonymous render', async () => {
        mockHeaders.mockResolvedValue(fakeHeaders(null));
        mockCookies.mockResolvedValue(fakeCookies(null));

        expect(await registered().bearer()).toBeNull();
    });

    it('falls through to the cookie when headers() throws outside a request scope', async () => {
        mockHeaders.mockRejectedValue(new Error('called outside a request scope'));
        mockCookies.mockResolvedValue(fakeCookies('cookie-token'));

        expect(await registered().bearer()).toBe('cookie-token');
    });

    it('returns null when cookies() throws rather than breaking the read', async () => {
        mockHeaders.mockResolvedValue(fakeHeaders(null));
        mockCookies.mockRejectedValue(new Error('edge context'));

        expect(await registered().bearer()).toBeNull();
    });
});

describe('register — route resolver', () => {
    beforeEach(() => {
        mockHeaders.mockReset();
        mockCookies.mockReset();
    });

    it('labels the route from the x-pathname header middleware injects', async () => {
        mockHeaders.mockResolvedValue(fakeHeaders(null, '/dashboard'));

        expect(await registered().route()).toBe('/dashboard');
    });

    it('falls back to "unknown" for contexts that bypass middleware', async () => {
        mockHeaders.mockResolvedValue(fakeHeaders(null, null));

        expect(await registered().route()).toBe('unknown');
    });
});
