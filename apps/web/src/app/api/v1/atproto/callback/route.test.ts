import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('server-only', () => ({}));
vi.mock('@vox-pop/bff-client/config/app', () => ({
    APP_CONFIG: { BASE_URL: 'https://voxpop.app' },
}));
vi.mock('@vox-pop/bff-client/logger', () => ({
    default: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
    correlationId: () => 'test-req-id',
}));

const mockCallback = vi.fn();
vi.mock('@/lib/atproto/client', () => ({
    getAtprotoOAuthClient: (baseUrl?: string) => {
        clientBases.push(baseUrl);
        return { callback: mockCallback };
    },
    // The route resolves this from the request's `Host` so a ceremony started
    // on the operator console lands back there (`specs/admin-dashboard.md` § 4).
    // Pinned to the dashboard origin here — the split's own behaviour is
    // covered in `src/lib/atproto/client.test.ts`.
    resolveAtprotoBaseUrl: () => 'https://voxpop.app',
}));

/** Base URLs `getAtprotoOAuthClient` was called with, newest last. */
const clientBases: (string | undefined)[] = [];

const originalFetch = global.fetch;
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
    // Stream 4 F7 A2: the identity system endpoints prefer the BFF base.
    // Set VOXPOP as primary and clear CORE so assertions are unambiguous;
    // the transitional CORE fallback is exercised by its own test below.
    process.env.VOXPOP_API_BASE_URL = 'http://bff.test';
    delete process.env.CORE_API_BASE_URL;
    process.env.SYSTEM_AUTH_TOKEN = 'test-system-token';
    vi.clearAllMocks();
    fetchMock = vi.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
});
afterEach(() => {
    global.fetch = originalFetch;
    delete process.env.VOXPOP_API_BASE_URL;
});

import { GET } from './route';

function makeState(payload: { uid: string; handle: string }): string {
    return Buffer.from(JSON.stringify(payload)).toString('base64url');
}

/** State for the mobile handoff flow — arbitrary keys, so rogue ones can be tested. */
function makeMobileState(payload: Record<string, unknown>): string {
    return Buffer.from(JSON.stringify({ mode: 'login-mobile', ...payload })).toString('base64url');
}

const VERIFIER = 'aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5bC7dE9f';

/** A 200 from `POST /system/atproto/signin`. */
function signinOk(uid = 'u1'): Response {
    return new Response(JSON.stringify({ success: true, data: { uid, isNewUser: false } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
    });
}

/** A 200 from `PUT /system/atproto-handoff/:code`. */
function handoffOk(): Response {
    return new Response(JSON.stringify({ success: true, data: null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
    });
}

describe('GET /api/v1/atproto/callback', () => {
    it('redirects to error when state is missing', async () => {
        mockCallback.mockResolvedValue({ session: { did: 'did:plc:abc' }, state: null });
        const req = new NextRequest('http://localhost/api/v1/atproto/callback?code=abc');
        const res = await GET(req);
        expect(res.status).toBe(307);
        expect(res.headers.get('location')).toContain('atproto=error');
    });

    it('writes bluesky identity via the BFF system endpoint and redirects on success', async () => {
        const state = makeState({ uid: 'user-1', handle: 'brad.bsky.social' });
        mockCallback.mockResolvedValue({ session: { did: 'did:plc:abc' }, state });
        fetchMock.mockResolvedValueOnce(
            new Response(JSON.stringify({ success: true, data: null }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            }),
        );

        const req = new NextRequest(`http://localhost/api/v1/atproto/callback?code=abc&state=${state}`);
        const res = await GET(req);

        expect(res.status).toBe(307);
        expect(res.headers.get('location')).toContain('atproto=connected');

        // The write goes via HTTP to the BFF, not firebase-admin.
        // Verify the request shape.
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('http://bff.test/api/v1/system/users/user-1/bluesky-identity');
        expect((init as RequestInit).method).toBe('PUT');
        const headers = new Headers((init as RequestInit).headers);
        expect(headers.get('Authorization')).toBe('Bearer test-system-token');
        const body = JSON.parse((init as RequestInit).body as string);
        expect(body).toEqual({ handle: 'brad.bsky.social', did: 'did:plc:abc' });
    });

    it('is a misconfig (no fetch) when VOXPOP_API_BASE_URL is unset — the core-api fallback is gone (E2)', async () => {
        delete process.env.VOXPOP_API_BASE_URL;

        const state = makeState({ uid: 'user-1', handle: 'brad.bsky.social' });
        mockCallback.mockResolvedValue({ session: { did: 'did:plc:abc' }, state });

        const req = new NextRequest(`http://localhost/api/v1/atproto/callback?code=abc&state=${state}`);
        const res = await GET(req);

        // With no base there is nothing to call — the route surfaces the
        // misconfig rather than silently reaching for a deleted backend.
        expect(fetchMock).not.toHaveBeenCalled();
        expect(res.status).toBe(307);
        expect(res.headers.get('location')).toContain('reason=misconfig');
    });

    it('redirects to error?reason=account_missing when the BFF returns 404', async () => {
        const state = makeState({ uid: 'missing-uid', handle: 'brad.bsky.social' });
        mockCallback.mockResolvedValue({ session: { did: 'did:plc:abc' }, state });
        fetchMock.mockResolvedValueOnce(
            new Response(JSON.stringify({ success: false, error: { message: 'User not found' } }), {
                status: 404,
                headers: { 'Content-Type': 'application/json' },
            }),
        );

        const req = new NextRequest(`http://localhost/api/v1/atproto/callback?code=abc&state=${state}`);
        const res = await GET(req);

        expect(res.status).toBe(307);
        expect(res.headers.get('location')).toContain('atproto=error');
        expect(res.headers.get('location')).toContain('reason=account_missing');
    });

    it('redirects to error?reason=transport on fetch failure', async () => {
        const state = makeState({ uid: 'user-1', handle: 'brad.bsky.social' });
        mockCallback.mockResolvedValue({ session: { did: 'did:plc:abc' }, state });
        fetchMock.mockRejectedValueOnce(new Error('connection refused'));

        const req = new NextRequest(`http://localhost/api/v1/atproto/callback?code=abc&state=${state}`);
        const res = await GET(req);

        expect(res.status).toBe(307);
        expect(res.headers.get('location')).toContain('reason=transport');
    });

    it('redirects to error?reason=misconfig when env is missing', async () => {
        delete process.env.VOXPOP_API_BASE_URL;
        delete process.env.CORE_API_BASE_URL;

        const state = makeState({ uid: 'user-1', handle: 'brad.bsky.social' });
        mockCallback.mockResolvedValue({ session: { did: 'did:plc:abc' }, state });

        const req = new NextRequest(`http://localhost/api/v1/atproto/callback?code=abc&state=${state}`);
        const res = await GET(req);

        expect(res.status).toBe(307);
        expect(res.headers.get('location')).toContain('reason=misconfig');
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('redirects to error on OAuth failure', async () => {
        mockCallback.mockRejectedValue(new Error('OAuth flow failed'));
        const req = new NextRequest('http://localhost/api/v1/atproto/callback?code=bad');
        const res = await GET(req);
        expect(res.status).toBe(307);
        expect(res.headers.get('location')).toContain('atproto=error');
    });

    describe("mode: 'login-mobile'", () => {
        async function callWithState(state: string) {
            mockCallback.mockResolvedValue({ session: { did: 'did:plc:abc' }, state });
            const req = new NextRequest(
                `http://localhost/api/v1/atproto/callback?code=abc&state=${state}`,
            );
            return GET(req);
        }

        /**
         * The issuer call that sits between sign-in and the handoff store. Since
         * the collapse it returns the JWT pair as well as the `vps_` token, and
         * the mobile callback parks both.
         */
        const mobileSessionOk = () =>
            new Response(
                JSON.stringify({
                    success: true,
                    data: {
                        accessToken: 'jwt-access-abc',
                        accessExpiresAt: new Date(Date.now() + 900_000).toISOString(),
                        refreshToken: 'vpr_refresh-abc',
                        refreshExpiresAt: new Date(Date.now() + 432_000_000).toISOString(),
                        audience: 'creator',
                    },
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } },
            );

        const mobileHappyPath = () =>
            fetchMock
                .mockResolvedValueOnce(signinOk())
                .mockResolvedValueOnce(mobileSessionOk())
                .mockResolvedValueOnce(handoffOk());

        it('stores the session under a fresh code and deep-links it to the app', async () => {
            mobileHappyPath();

            const res = await callWithState(
                makeMobileState({ handle: 'brad.bsky.social', verifier: VERIFIER }),
            );

            expect(res.status).toBe(302);
            const location = res.headers.get('location') ?? '';
            expect(location.startsWith('voxpop://auth/callback?')).toBe(true);

            // The code the app receives must be the one the BFF was told about.
            const code = new URL(location).searchParams.get('code');
            expect(code).toBeTruthy();

            const [handoffUrl, handoffInit] = fetchMock.mock.calls[2];
            expect(handoffUrl).toBe(
                `http://bff.test/api/v1/system/atproto-handoff/${encodeURIComponent(code as string)}`,
            );
            expect((handoffInit as RequestInit).method).toBe('PUT');
            expect(JSON.parse((handoffInit as RequestInit).body as string)).toEqual({
                uid: 'u1',
                verifier: VERIFIER,
                // Parked alongside, for collapse phase 3 to switch onto.
                accessToken: 'jwt-access-abc',
                accessExpiresAt: expect.any(String),
                refreshToken: 'vpr_refresh-abc',
                refreshExpiresAt: expect.any(String),
            });

            // The session itself must never reach the deep link.
            expect(location).not.toContain('jwt-access-abc');
            expect(location).not.toContain('vpr_refresh-abc');
        });

        it('ignores a redirect target smuggled into state — the deep link is hardcoded', async () => {
            mobileHappyPath();

            const res = await callWithState(
                makeMobileState({
                    handle: 'brad.bsky.social',
                    verifier: VERIFIER,
                    // `state` comes from an unauthenticated authorize-login call,
                    // so an attacker controls these. Honouring either would hand
                    // them the sign-in.
                    redirectUri: 'evil://steal/callback',
                    returnUrl: 'https://evil.example/callback',
                }),
            );

            const location = res.headers.get('location') ?? '';
            expect(location.startsWith('voxpop://auth/callback?')).toBe(true);
            expect(location).not.toContain('evil');
        });

        it('deep-links an error when state carries no verifier', async () => {
            const res = await callWithState(makeMobileState({ handle: 'brad.bsky.social' }));

            expect(res.status).toBe(302);
            expect(res.headers.get('location')).toBe(
                'voxpop://auth/callback?error=missing_verifier',
            );
            // Nothing was minted — the flow stops before signin.
            expect(fetchMock).not.toHaveBeenCalled();
        });

        it('deep-links an error when the BFF signin fails', async () => {
            fetchMock.mockResolvedValueOnce(
                new Response(JSON.stringify({ success: false }), { status: 500 }),
            );

            const res = await callWithState(
                makeMobileState({ handle: 'brad.bsky.social', verifier: VERIFIER }),
            );

            expect(res.status).toBe(302);
            expect(res.headers.get('location')).toContain('error=upstream_500');
        });

        it('deep-links an error when the handoff store rejects', async () => {
            fetchMock
                .mockResolvedValueOnce(signinOk())
                .mockResolvedValueOnce(
                    new Response(JSON.stringify({ success: false }), { status: 400 }),
                );

            const res = await callWithState(
                makeMobileState({ handle: 'brad.bsky.social', verifier: VERIFIER }),
            );

            expect(res.status).toBe(302);
            expect(res.headers.get('location')).toContain('error=upstream_400');
        });

        it('sets no web session cookies', async () => {
            fetchMock.mockResolvedValueOnce(signinOk()).mockResolvedValueOnce(handoffOk());

            const res = await callWithState(
                makeMobileState({ handle: 'brad.bsky.social', verifier: VERIFIER }),
            );

            // Cookies are unreachable from a native app; the mobile path hands
            // its credential over the deep link and must leave none behind.
            expect(res.cookies.get('__session')).toBeUndefined();
            expect(res.cookies.get('vp_browser_token')).toBeUndefined();
        });
    });

    it('builds its OAuth client for the origin the request resolved to', async () => {
        // Not the default. The PDS redirects to the URI the flow authorized
        // with, so a ceremony started on the operator console arrives here on
        // the console's hostname and must be completed by *that* client — the
        // dashboard client's metadata does not list the admin redirect URI, and
        // the exchange would fail `invalid_grant`. Guards the wiring, not the
        // resolution itself (see `src/lib/atproto/client.test.ts`).
        clientBases.length = 0;
        mockCallback.mockResolvedValue({ session: { did: 'did:plc:abc' }, state: '' });

        await GET(new NextRequest('http://localhost/api/v1/atproto/callback?code=abc'));

        expect(clientBases).toEqual(['https://voxpop.app']);
    });

    describe("mode: 'login' (browser)", () => {
        async function callWithState(state: string) {
            mockCallback.mockResolvedValue({ session: { did: 'did:plc:abc' }, state });
            const req = new NextRequest(
                `http://localhost/api/v1/atproto/callback?code=abc&state=${state}`,
            );
            return GET(req);
        }

        /** State for the browser login flow. */
        const loginState = () =>
            Buffer.from(
                JSON.stringify({ mode: 'login', handle: 'brad.bsky.social' }),
            ).toString('base64url');

        /**
         * The collapsed issuer's response. No `browserToken`: since phase 3 the
         * browser login does not ask for one, because the readable cookie now
         * carries the access token itself.
         */
        const sessionOk = (extra: Record<string, unknown> = {}) =>
            new Response(
                JSON.stringify({
                    success: true,
                    data: {
                        sessionJwt: 'session-jwt-val',
                        sessionExpiresAt: new Date(Date.now() + 900_000).toISOString(),
                        accessToken: 'session-jwt-val',
                        accessExpiresAt: new Date(Date.now() + 900_000).toISOString(),
                        refreshToken: 'vpr_refresh123',
                        refreshExpiresAt: new Date(Date.now() + 432_000_000).toISOString(),
                        audience: 'creator',
                        ...extra,
                    },
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } },
            );

        /** A well-formed response that silently omits a credential. */
        const sessionMissingRefreshToken = () =>
            sessionOk({ refreshToken: undefined, refreshExpiresAt: undefined });

        // Two calls, down from three: the collapse folded the browser-token
        // mint into the session mint, and phase 3 stopped asking for a browser
        // token at all. (Identity phase 2 had already removed a fourth, the
        // Identity Toolkit custom-token exchange.)
        const happyPath = () =>
            fetchMock.mockResolvedValueOnce(signinOk()).mockResolvedValueOnce(sessionOk());

        it('completes the login server-side and lands the user on /', async () => {
            happyPath();

            const res = await callWithState(loginState());

            expect(res.status).toBe(307);
            expect(res.headers.get('location')).toBe('https://voxpop.app/');
            // No detour through a completion page — that round trip existed only
            // to borrow the browser's Firebase SDK for the token exchange.
            expect(res.headers.get('location')).not.toContain('complete-atproto-login');
        });

        it('sets two cookies: a readable access token and an HttpOnly refresh token', async () => {
            happyPath();

            const res = await callWithState(loginState());

            // Readable by design — browser JS needs it to build an
            // Authorization header, and `authenticatedApi` is the only way it
            // can. A third cookie existed solely to carry a readable copy;
            // collapse phase 4 deleted it and dropped `HttpOnly` here instead.
            const session = res.cookies.get('__session');
            expect(session?.value).toBe('session-jwt-val');
            expect(session?.httpOnly).toBe(false);

            // The refresh token buys credentials; it is never presented to an
            // API, so JS has no business reading it. This is the line that
            // makes the readable access token acceptable: 15 minutes of
            // exposure, not 5 days of renewal.
            const refresh = res.cookies.get('vp_refresh');
            expect(refresh?.value).toBe('vpr_refresh123');
            expect(refresh?.httpOnly).toBe(true);

            expect(res.cookies.get('vp_browser_token')).toBeUndefined();
        });

        it('asks the BFF for a session from the uid, with no custom token anywhere', async () => {
            happyPath();

            await callWithState(loginState());

            // The sign-in route issues no credential to anybody since phase 4 —
            // apps/web never asked for one, and the flag it used to send is gone
            // rather than sent as `false`.
            const signinCall = fetchMock.mock.calls[0];
            expect(JSON.parse(signinCall[1].body)).toEqual({
                did: 'did:plc:abc',
                handle: 'brad.bsky.social',
            });

            const sessionCall = fetchMock.mock.calls[1];
            expect(sessionCall[0]).toContain('/api/v1/system/auth/session');
            expect(JSON.parse(sessionCall[1].body)).toEqual({
                uid: 'u1',
                audience: 'creator',
                // The DID the ceremony just proved, lifted onto the session as
                // a claim. This is the ONLY door that can set it — see below.
                did: 'did:plc:abc',
            });

            // Identity Toolkit is not involved at all any more.
            for (const call of fetchMock.mock.calls) {
                expect(String(call[0])).not.toContain('identitytoolkit.googleapis.com');
            }
        });

        it('carries the DID the ceremony verified, not the one the state asked for', async () => {
            // The DID comes off the completed OAuth session, never off the
            // attacker-controllable `state` payload. `requireAdmin()` in the BFF
            // treats this claim as proof of the OAuth path
            // (`specs/admin-dashboard.md` § 3.3), so a DID sourced from anywhere
            // an unauthenticated caller can write would turn the admin allowlist
            // into a self-service grant.
            happyPath();

            await callWithState(loginState());

            const sessionBody = JSON.parse(fetchMock.mock.calls[1][1].body);
            expect(sessionBody.did).toBe('did:plc:abc');
        });

        it('gets its credentials in one call, never touching /browser-session', async () => {
            happyPath();

            await callWithState(loginState());

            expect(fetchMock).toHaveBeenCalledTimes(2);
            for (const call of fetchMock.mock.calls) {
                expect(String(call[0])).not.toContain('/browser-session');
            }
        });

        it('refuses the login when the issuer omits a credential', async () => {
            // A creator with no refresh token has a session that dies silently
            // in 15 minutes with no way to renew — and nothing in the UI would
            // announce it. Failing the login outright is the better answer;
            // there is no fallback route to try.
            fetchMock
                .mockResolvedValueOnce(signinOk())
                .mockResolvedValueOnce(sessionMissingRefreshToken());

            const res = await callWithState(loginState());

            expect(res.headers.get('location')).toContain('/login');
            expect(res.cookies.get('vp_browser_token')).toBeUndefined();
            expect(res.cookies.get('__session')).toBeUndefined();
        });

        it('redirects to /login without cookies when the session mint fails', async () => {
            fetchMock
                .mockResolvedValueOnce(signinOk())
                .mockResolvedValueOnce(new Response('nope', { status: 500 }));

            const res = await callWithState(loginState());

            expect(res.status).toBe(307);
            expect(res.headers.get('location')).toContain('/login?error=atproto_');
            // A half-completed login must leave no usable credential behind.
            expect(res.cookies.get('__session')).toBeUndefined();
            expect(res.cookies.get('vp_refresh')).toBeUndefined();
            expect(res.cookies.get('vp_browser_token')).toBeUndefined();
        });

        it('redirects to /login when the BFF sign-in fails, without minting', async () => {
            fetchMock.mockResolvedValueOnce(
                new Response(JSON.stringify({ success: false }), { status: 500 }),
            );

            const res = await callWithState(loginState());

            expect(res.status).toBe(307);
            expect(res.headers.get('location')).toContain('/login?error=atproto_upstream_500');
            expect(fetchMock).toHaveBeenCalledTimes(1);
        });
    });
});
