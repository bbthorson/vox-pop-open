import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { SIGNED_IN_ACCOUNT_COOKIE, decodeSignedInAccount } from '@/lib/atproto/recent-accounts';

vi.mock('server-only', () => ({}));
vi.mock('@vox-pop/bff-client/config/app', () => ({
    APP_CONFIG: { BASE_URL: 'https://voxpop.app', PUBLIC_BASE_URL: 'https://voxpop.audio' },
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

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
    // Stream 4 F7 A2: the identity system endpoints prefer the BFF base.
    // Set VOXPOP as primary and clear CORE so assertions are unambiguous;
    // the transitional CORE fallback is exercised by its own test below.
    vi.stubEnv('VOXPOP_API_BASE_URL', 'http://bff.test');
    vi.stubEnv('CORE_API_BASE_URL', undefined);
    vi.stubEnv('SYSTEM_AUTH_TOKEN', 'test-system-token');
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
});

import { GET } from './route';

/**
 * The nonce binding the ceremony to the browser that started it. Every happy
 * path below carries a matching pair — appState value and cookie — because
 * without both the callback refuses, which is the point of the binding
 * (`src/lib/atproto/oauth-nonce.ts`).
 */
const NONCE = 'nonce-value-that-is-thirty-two-ch';

/**
 * A `mode: 'login'` state. This used to build the *connect* flow's state — that
 * mode was removed with the ceremony (Bluesky is the login now), so the nonce
 * tests below, which are about the binding rather than about any one mode, were
 * repointed at login rather than deleted with it.
 */
function makeState(payload: { handle: string; nonce?: string | null }): string {
    const { nonce, ...rest } = payload;
    return Buffer.from(
        JSON.stringify(nonce === null ? { mode: 'login', ...rest } : { mode: 'login', ...rest, nonce: nonce ?? NONCE }),
    ).toString('base64url');
}

/** A callback request carrying the nonce cookie, as the initiating browser would. */
function callbackRequest(state: string, cookieNonce: string | null = NONCE): NextRequest {
    const req = new NextRequest(
        `http://localhost/api/v1/atproto/callback?code=abc&state=${state}`,
        cookieNonce === null
            ? undefined
            : { headers: { cookie: `vp_atproto_nonce=${cookieNonce}` } },
    );
    return req;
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
    it('redirects to the login page when state is missing', async () => {
        mockCallback.mockResolvedValue({ session: { did: 'did:plc:abc' }, state: null });
        const req = new NextRequest('http://localhost/api/v1/atproto/callback?code=abc');
        const res = await GET(req);
        expect(res.status).toBe(307);
        // Not `/settings`: every flow that reaches here is a sign-in, so the
        // caller is not signed in and `/settings` is behind the middleware's
        // protected prefixes — it bounced to `/login` with the reason stripped.
        expect(res.headers.get('location')).toContain('/login?error=atproto_missing_state');
    });

    it('redirects to the login page on OAuth failure, without forwarding upstream text', async () => {
        mockCallback.mockRejectedValue(new Error('OAuth flow failed'));
        const req = new NextRequest('http://localhost/api/v1/atproto/callback?code=bad');
        const res = await GET(req);
        expect(res.status).toBe(307);
        const location = res.headers.get('location')!;
        expect(location).toContain('/login?error=atproto_callback_failed');
        // The thrown message is PDS/client text and stays in the log line.
        expect(location).not.toContain('OAuth flow failed');
    });

    /**
     * Binding the callback to the browser that started the ceremony
     * (launch audit blocker 3).
     *
     * `state` is opaque to the PDS — the library keeps our payload server-side
     * — so the values in it were never attacker-supplied. What was missing is
     * the other half: nothing tied the browser *completing* the flow to the one
     * that *started* it, so any browser reaching a valid callback URL finished
     * the ceremony and took the cookies. That is login CSRF: an attacker starts
     * a flow with their own Bluesky account, gets a victim to open the callback,
     * and the victim is signed in as the attacker — everything they record
     * afterwards lands in the attacker's inbox.
     */
    describe('browser binding (nonce)', () => {
        it('refuses a login callback from a browser with no nonce cookie', async () => {
            const state = Buffer.from(
                JSON.stringify({ mode: 'login', handle: 'brad.bsky.social', nonce: NONCE }),
            ).toString('base64url');
            mockCallback.mockResolvedValue({ session: { did: 'did:plc:abc' }, state });

            const res = await GET(callbackRequest(state, null));

            expect(res.headers.get('location')).toContain('atproto_state_mismatch');
            // Nothing was minted and nothing was written.
            expect(fetchMock).not.toHaveBeenCalled();
        });

        it("refuses a login callback whose cookie is a different browser's nonce", async () => {
            const state = Buffer.from(
                JSON.stringify({ mode: 'login', handle: 'brad.bsky.social', nonce: NONCE }),
            ).toString('base64url');
            mockCallback.mockResolvedValue({ session: { did: 'did:plc:abc' }, state });

            const res = await GET(callbackRequest(state, 'some-other-browsers-nonce-value!'));

            expect(res.headers.get('location')).toContain('atproto_state_mismatch');
            expect(fetchMock).not.toHaveBeenCalled();
        });

        it('refuses a ceremony started before the nonce shipped, rather than grandfathering it', async () => {
            // The state store's TTL is ten minutes, so the whole population of
            // these is gone ten minutes after deploy and the cost is one extra
            // click. Accepting a nonce-less state would leave the hole open for
            // anyone who could craft one.
            const state = makeState({ handle: 'brad.bsky.social', nonce: null });
            mockCallback.mockResolvedValue({ session: { did: 'did:plc:abc' }, state });

            const res = await GET(callbackRequest(state));

            expect(res.headers.get('location')).toContain('atproto_state_mismatch');
            expect(fetchMock).not.toHaveBeenCalled();
        });

        it('clears the nonce cookie once the ceremony ends', async () => {
            const state = makeState({ handle: 'brad.bsky.social', nonce: null });
            mockCallback.mockResolvedValue({ session: { did: 'did:plc:abc' }, state });

            const res = await GET(callbackRequest(state));

            // Refused for the missing nonce — but the cookie is cleared on the
            // way out either way, which is what this pins.
            expect(res.cookies.get('vp_atproto_nonce')?.value).toBe('');
        });
    });

    /**
     * The connect ceremony is gone (Bluesky is the login). What used to be the
     * fall-through branch — an absent or unrecognized mode — wrote an identity;
     * it refuses now. A state minted before the removal decodes to
     * `mode: undefined` and lands here.
     */
    describe('retired connect flow', () => {
        it('refuses a callback with no mode rather than writing an identity', async () => {
            const state = Buffer.from(
                JSON.stringify({ uid: 'user-1', handle: 'brad.bsky.social', nonce: NONCE }),
            ).toString('base64url');
            mockCallback.mockResolvedValue({ session: { did: 'did:plc:abc' }, state });

            const res = await GET(callbackRequest(state));

            expect(res.status).toBe(307);
            expect(res.headers.get('location')).toContain('/login?error=atproto_unknown_mode');
            // The whole point: no system call is made.
            expect(fetchMock).not.toHaveBeenCalled();
        });

        it('refuses an explicit mode: connect the same way', async () => {
            const state = Buffer.from(
                JSON.stringify({ mode: 'connect', uid: 'user-1', handle: 'brad.bsky.social', nonce: NONCE }),
            ).toString('base64url');
            mockCallback.mockResolvedValue({ session: { did: 'did:plc:abc' }, state });

            const res = await GET(callbackRequest(state));

            expect(res.headers.get('location')).toContain('/login?error=atproto_unknown_mode');
            expect(fetchMock).not.toHaveBeenCalled();
        });
    });

    describe("mode: 'login-mobile'", () => {
        async function callWithState(state: string, cookieNonce: string | null = NONCE) {
            mockCallback.mockResolvedValue({ session: { did: 'did:plc:abc' }, state });
            return GET(callbackRequest(state, cookieNonce));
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
        async function callWithState(state: string, cookieNonce: string | null = NONCE) {
            mockCallback.mockResolvedValue({ session: { did: 'did:plc:abc' }, state });
            return GET(callbackRequest(state, cookieNonce));
        }

        /** State for the browser login flow. */
        const loginState = (nonce: string | null = NONCE) =>
            Buffer.from(
                JSON.stringify({
                    mode: 'login',
                    handle: 'brad.bsky.social',
                    ...(nonce === null ? {} : { nonce }),
                }),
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
            // No detour through a completion page — the BFF issues the session
            // on this request, so there is no client-side exchange to run.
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

        it('names the account that signed in, for /login to remember, and nothing more', async () => {
            happyPath();

            const res = await callWithState(loginState());

            const marker = res.cookies.get(SIGNED_IN_ACCOUNT_COOKIE);
            expect(marker?.httpOnly).toBe(false);
            expect(marker?.maxAge).toBe(300);
            // The DID the authorization server vouched for and the handle typed;
            // no credential, so a cookie script can read is fine.
            expect(decodeSignedInAccount(marker?.value ?? '')).toEqual({
                did: 'did:plc:abc',
                handle: 'brad.bsky.social',
            });
        });

        it('names no account when the sign-in fails', async () => {
            fetchMock.mockResolvedValueOnce(signinOk()).mockResolvedValueOnce(sessionMissingRefreshToken());

            const res = await callWithState(loginState());

            expect(res.cookies.get(SIGNED_IN_ACCOUNT_COOKIE)).toBeUndefined();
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
            });

            // Identity Toolkit is not involved at all any more.
            for (const call of fetchMock.mock.calls) {
                expect(String(call[0])).not.toContain('identitytoolkit.googleapis.com');
            }
        });

        it('sends the verified DID to signin, and no DID at all to the mint', async () => {
            // The DID still comes off the completed OAuth session rather than
            // the attacker-controllable `state` payload — but it now reaches the
            // BFF only through `/system/atproto/signin`, which *stores* it on
            // the account. The mint reads it back from there.
            //
            // Sending it on the mint is what made `requireAdmin()`'s proof of
            // the OAuth path (`specs/admin-dashboard.md` § 3.3) forgeable by
            // anything holding `SYSTEM_AUTH_TOKEN`: a body field could name any
            // DID against any uid. This assertion is the regression guard.
            happyPath();

            await callWithState(loginState());

            expect(JSON.parse(fetchMock.mock.calls[0][1].body).did).toBe('did:plc:abc');

            const sessionBody = JSON.parse(fetchMock.mock.calls[1][1].body);
            expect(sessionBody.did).toBeUndefined();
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

describe("GET /api/v1/atproto/callback — mode 'login-responder'", () => {
    const RETURN_TO = '/@creator/3mi5a5dynk2n3?pending=pend_abc';

    function responderState(payload: Record<string, unknown>): string {
        return Buffer.from(JSON.stringify({ mode: 'login-responder', ...payload })).toString('base64url');
    }

    /** No nonce cookie: the replier started on apps/public's origin, not this one. */
    function responderRequest(state: string): NextRequest {
        return new NextRequest(`http://localhost/api/v1/atproto/callback?code=abc&state=${state}`);
    }

    it('parks the uid and sends the code back to the prompt page in the fragment', async () => {
        mockCallback.mockResolvedValue({
            session: { did: 'did:plc:replier' },
            state: responderState({ handle: 'r.bsky.social', verifier: VERIFIER, returnTo: RETURN_TO }),
        });
        fetchMock.mockResolvedValueOnce(signinOk('u-replier')).mockResolvedValueOnce(handoffOk());

        const res = await GET(responderRequest(responderState({})));

        expect(res.status).toBe(303);
        const location = new URL(res.headers.get('location')!);
        expect(`${location.origin}${location.pathname}${location.search}`).toBe(`https://voxpop.audio${RETURN_TO}`);
        const code = new URLSearchParams(location.hash.slice(1)).get('atproto_code');
        expect(code).toBeTruthy();

        // The code is parked under the responder store, with the uid and the
        // verifier from the appState — never a session.
        const [url, init] = fetchMock.mock.calls[1];
        expect(url).toBe(`http://bff.test/api/v1/system/atproto-handoff/responder/${encodeURIComponent(code!)}`);
        expect(JSON.parse(init.body)).toEqual({ uid: 'u-replier', verifier: VERIFIER });
    });

    it('needs no nonce cookie: the verifier binds the browser instead', async () => {
        mockCallback.mockResolvedValue({
            session: { did: 'did:plc:replier' },
            state: responderState({ handle: 'r.bsky.social', verifier: VERIFIER, returnTo: RETURN_TO }),
        });
        fetchMock.mockResolvedValueOnce(signinOk()).mockResolvedValueOnce(handoffOk());

        const res = await GET(responderRequest(responderState({})));
        expect(res.headers.get('location')).not.toContain('atproto_state_mismatch');
    });

    it('never redirects off the capture surface, whatever returnTo says', async () => {
        mockCallback.mockResolvedValue({
            session: { did: 'did:plc:replier' },
            state: responderState({ handle: 'r', verifier: VERIFIER, returnTo: '//evil.example/x' }),
        });
        fetchMock.mockResolvedValueOnce(signinOk()).mockResolvedValueOnce(handoffOk());

        const res = await GET(responderRequest(responderState({})));
        const location = new URL(res.headers.get('location')!);
        expect(location.origin).toBe('https://voxpop.audio');
        expect(location.pathname).toBe('/');
    });

    it('reports a failed sign-in to the prompt page, not to /login', async () => {
        mockCallback.mockResolvedValue({
            session: { did: 'did:plc:replier' },
            state: responderState({ handle: 'r', verifier: VERIFIER, returnTo: RETURN_TO }),
        });
        fetchMock.mockResolvedValueOnce(new Response('nope', { status: 500 }));

        const res = await GET(responderRequest(responderState({})));
        const location = new URL(res.headers.get('location')!);
        expect(location.pathname).toBe('/@creator/3mi5a5dynk2n3');
        expect(location.hash).toBe('#atproto_error=signin_failed');
    });

    it('refuses a ceremony with no verifier', async () => {
        mockCallback.mockResolvedValue({
            session: { did: 'did:plc:replier' },
            state: responderState({ handle: 'r', returnTo: RETURN_TO }),
        });

        const res = await GET(responderRequest(responderState({})));
        expect(res.headers.get('location')).toContain('#atproto_error=signin_failed');
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('sends a replier who declined at their PDS back to the prompt page', async () => {
        const state = responderState({ handle: 'r', verifier: VERIFIER, returnTo: RETURN_TO });
        mockCallback.mockRejectedValue(Object.assign(new Error('access_denied'), { state }));

        const res = await GET(responderRequest(state));
        const location = new URL(res.headers.get('location')!);
        expect(location.origin).toBe('https://voxpop.audio');
        expect(location.hash).toBe('#atproto_error=callback_failed');
    });
});
