import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ApiError } from '@vox-pop/bff-client/client';
import { SessionTokenAuthAdapter, SESSION_COOKIE } from './session-token-adapter';

/**
 * `SessionTokenAuthAdapter` shipped with no tests, which is how apps/web went
 * out with a login page whose only button could not start a sign-in: identity
 * phase 1 swapped this adapter in for the Firebase one and left `signIn`
 * returning a hard error, so `BlueskyLoginWidget` showed "Could not start
 * Bluesky sign-in" on every attempt. These cover the contract that widget and
 * the authenticated API transport actually depend on.
 */

const { getData, postData } = vi.hoisted(() => ({ getData: vi.fn(), postData: vi.fn() }));

vi.mock('@vox-pop/bff-client/client', async () => {
    const actual = await vi.importActual<typeof import('@vox-pop/bff-client/client')>(
        '@vox-pop/bff-client/client',
    );
    return { ...actual, api: { ...actual.api, getData, postData } };
});

function clearCookies() {
    for (const pair of document.cookie.split(';')) {
        const name = pair.split('=')[0]?.trim();
        if (name) document.cookie = `${name}=; Max-Age=0; path=/`;
    }
}

/**
 * A session JWT expiring `secondsFromNow` from now.
 *
 * Assembled by hand rather than signed with jose: the adapter only ever
 * *decodes* this (`secondsUntilExpiry`), nothing here verifies a signature, and
 * jose's signing path breaks under jsdom's `Uint8Array` — see the note in
 * `session-policy.test.ts`.
 */
function jwt(secondsFromNow: number, marker = 'tok'): string {
    const b64 = (o: unknown) =>
        btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    return [
        b64({ alg: 'EdDSA', typ: 'JWT' }),
        b64({ sub: 'uid-abc', marker, exp: Math.floor(Date.now() / 1000) + secondsFromNow }),
        'signature-not-checked',
    ].join('.');
}

/** Put a session JWT in the readable cookie, as the server would. */
function setSessionCookie(token: string) {
    document.cookie = `${SESSION_COOKIE}=${token}; path=/`;
}

describe('SessionTokenAuthAdapter', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        clearCookies();
    });
    afterEach(clearCookies);

    describe('signIn — AT Protocol OAuth', () => {
        it('returns the PDS authorization URL for the caller to navigate to', async () => {
            postData.mockResolvedValueOnce({ url: 'https://bsky.social/oauth/authorize?req=abc' });
            const adapter = new SessionTokenAuthAdapter();

            const result = await adapter.signIn({ method: 'did-oauth', handle: 'me.bsky.social' });

            // Same-origin by necessity — the DPoP handshake lives on this origin.
            expect(postData).toHaveBeenCalledWith('/atproto/authorize-login', {
                handle: 'me.bsky.social',
            });
            expect(result).toEqual({
                ok: true,
                value: {
                    method: 'did-oauth',
                    redirectUrl: 'https://bsky.social/oauth/authorize?req=abc',
                },
            });
        });

        it('errors cleanly when a 200 comes back without a url', async () => {
            // Guards the caller's `window.location.href = redirectUrl` from a
            // TypeError on a malformed-but-successful response.
            postData.mockResolvedValueOnce({});
            const adapter = new SessionTokenAuthAdapter();

            const result = await adapter.signIn({ method: 'did-oauth', handle: 'me.bsky.social' });

            expect(result.ok).toBe(false);
            expect(result.ok === false && result.error.code).toBe('internal-error');
        });

        it('maps a 429 from the auth rate limiter onto `rate-limited`', async () => {
            postData.mockRejectedValueOnce(new ApiError(429, 'Too many requests'));
            const adapter = new SessionTokenAuthAdapter();

            const result = await adapter.signIn({ method: 'did-oauth', handle: 'me.bsky.social' });

            expect(result).toEqual({ ok: false, error: { code: 'rate-limited' } });
        });

        it('surfaces the route error message when authorize-login fails', async () => {
            postData.mockRejectedValueOnce(new ApiError(502, 'Failed to resolve handle'));
            const adapter = new SessionTokenAuthAdapter();

            const result = await adapter.signIn({ method: 'did-oauth', handle: 'nope.invalid' });

            expect(result.ok).toBe(false);
            expect(result.ok === false && result.error).toEqual({
                code: 'internal-error',
                cause: 'Failed to resolve handle',
            });
        });

        it('refuses phone sign-in — apps/web has one door in', async () => {
            const adapter = new SessionTokenAuthAdapter();

            const result = await adapter.signIn({
                method: 'phone-otp',
                phoneNumber: '+15558675309',
            });

            expect(result.ok).toBe(false);
            expect(postData).not.toHaveBeenCalled();
        });
    });

    describe('identity resolution', () => {
        it('stays signed out when there is no browser token cookie', async () => {
            const adapter = new SessionTokenAuthAdapter();

            await adapter.whenReady();

            expect(adapter.getState()).toEqual({ status: 'signed-out' });
            expect(getData).not.toHaveBeenCalled();
        });

        it('resolves identity from /users/me, mapping `id` onto `uid`', async () => {
            const token = jwt(900);
            setSessionCookie(token);
            getData.mockResolvedValueOnce({ id: 'uid-abc', phoneNumber: '+15558675309' });
            const adapter = new SessionTokenAuthAdapter();

            await adapter.whenReady();

            // Identity still comes from the endpoint, not from decoding `sub`
            // locally: a claim this adapter cannot verify is not a session check.
            expect(getData).toHaveBeenCalledWith('/users/me', {
                headers: { Authorization: `Bearer ${token}` },
            });
            expect(adapter.getState()).toEqual({
                status: 'signed-in',
                user: { uid: 'uid-abc', phoneNumber: '+15558675309' },
            });
        });

        it('clears the stale cookie on 401 rather than failing every later call', async () => {
            setSessionCookie(jwt(900, 'revoked'));
            getData.mockRejectedValueOnce(new ApiError(401, 'Unauthorized'));
            const adapter = new SessionTokenAuthAdapter();

            await adapter.whenReady();

            expect(adapter.getState()).toEqual({ status: 'signed-out' });
            expect(document.cookie).not.toContain(SESSION_COOKIE);
        });

        it('keeps the credential when the identity check fails on the network', async () => {
            // Dropping the user to /login because one request failed offline is
            // a worse answer than keeping the session for the next call.
            const token = jwt(900);
            setSessionCookie(token);
            getData.mockRejectedValueOnce(new Error('network down'));
            const adapter = new SessionTokenAuthAdapter();

            await adapter.whenReady();

            expect(document.cookie).toContain(SESSION_COOKIE);
            expect(await adapter.getToken()).toEqual({ ok: true, value: token });
        });
    });

    describe('renewal', () => {
        /**
         * Collapse phase 3 put a 15-minute JWT where a 30-day opaque bearer
         * used to be, so this adapter needs a renewal path for the first time.
         * Middleware covers document navigations; these cover the tab that is
         * open and not navigating.
         */

        /**
         * Make the refresh route "succeed" by planting the cookie it would set,
         * and hand back the token it planted so callers can assert on identity
         * rather than on a marker (the payload is base64, so the raw token
         * string never literally contains one).
         */
        function refreshSucceedsWith(token = jwt(900, 'renewed')): string {
            postData.mockImplementationOnce(async (path: string) => {
                expect(path).toBe('/auth/session/refresh');
                setSessionCookie(token);
                return { accessExpiresAt: new Date(Date.now() + 900_000).toISOString() };
            });
            return token;
        }

        it('returns the token untouched while it has time left', async () => {
            const token = jwt(900);
            setSessionCookie(token);
            getData.mockResolvedValue({ id: 'uid-abc', phoneNumber: null });
            const adapter = new SessionTokenAuthAdapter();
            await adapter.whenReady();
            postData.mockClear();

            expect(await adapter.getToken()).toEqual({ ok: true, value: token });
            expect(postData).not.toHaveBeenCalled();
        });

        it('renews before the token expires, not after a call has failed', async () => {
            // Inside the threshold but still technically valid: the point is to
            // renew ahead of the request that would otherwise 401 mid-flight.
            setSessionCookie(jwt(30));
            getData.mockResolvedValue({ id: 'uid-abc', phoneNumber: null });
            const adapter = new SessionTokenAuthAdapter();
            await adapter.whenReady();
            postData.mockClear();
            const renewed = refreshSucceedsWith();

            const result = await adapter.getToken();

            expect(postData).toHaveBeenCalledWith('/auth/session/refresh', undefined);
            expect(result).toEqual({ ok: true, value: renewed });
        });

        it('single-flights concurrent renewals into one refresh call', async () => {
            // THE point of `renew()`. Without it, parallel hooks each redeem
            // the same refresh token; the BFF reads concurrent redemptions as
            // theft and revokes the whole family — signing the user out exactly
            // when the app is busiest.
            setSessionCookie(jwt(30));
            getData.mockResolvedValue({ id: 'uid-abc', phoneNumber: null });
            const adapter = new SessionTokenAuthAdapter();
            await adapter.whenReady();
            postData.mockClear();

            const renewed = jwt(900, 'renewed');
            let release!: () => void;
            const gate = new Promise<void>((resolve) => {
                release = resolve;
            });
            postData.mockImplementationOnce(async () => {
                await gate;
                setSessionCookie(renewed);
                return { accessExpiresAt: new Date(Date.now() + 900_000).toISOString() };
            });

            const all = Promise.all([
                adapter.getToken(),
                adapter.getToken(),
                adapter.getToken(),
            ]);
            release();
            const results = await all;

            expect(postData).toHaveBeenCalledTimes(1);
            for (const result of results) {
                expect(result).toEqual({ ok: true, value: renewed });
            }
        });

        it('allows a later renewal after an earlier one failed', async () => {
            // The in-flight slot is cleared in a `finally`; leaving a rejected
            // promise parked there would wedge every subsequent call.
            setSessionCookie(jwt(30));
            getData.mockResolvedValue({ id: 'uid-abc', phoneNumber: null });
            const adapter = new SessionTokenAuthAdapter();
            await adapter.whenReady();
            postData.mockClear();

            postData.mockRejectedValueOnce(new Error('network down'));
            await adapter.getToken();

            const renewed = refreshSucceedsWith();
            const result = await adapter.getToken();

            expect(postData).toHaveBeenCalledTimes(2);
            expect(result).toEqual({ ok: true, value: renewed });
        });

        it('keeps the session on a transient renewal failure', async () => {
            // Offline is not a sign-out: the session may be perfectly alive and
            // the next call can retry.
            const token = jwt(30);
            setSessionCookie(token);
            getData.mockResolvedValue({ id: 'uid-abc', phoneNumber: null });
            const adapter = new SessionTokenAuthAdapter();
            await adapter.whenReady();
            postData.mockClear();
            postData.mockRejectedValueOnce(new Error('network down'));

            expect(await adapter.getToken()).toEqual({ ok: true, value: token });
            expect(adapter.getState().status).toBe('signed-in');
        });

        it('signs out when the refresh family is dead', async () => {
            // 401 from the refresh route means expired, unknown, or burned for
            // reuse. The route has already cleared the cookies.
            setSessionCookie(jwt(30));
            getData.mockResolvedValue({ id: 'uid-abc', phoneNumber: null });
            const adapter = new SessionTokenAuthAdapter();
            await adapter.whenReady();
            postData.mockClear();
            postData.mockImplementationOnce(async () => {
                clearCookies();
                throw new ApiError(401, 'Session refresh rejected');
            });

            const result = await adapter.getToken();

            expect(result).toEqual({ ok: false, error: { code: 'not-signed-in' } });
            expect(adapter.getState()).toEqual({ status: 'signed-out' });
        });

        it('renews past a cookie that is not a decodable JWT', async () => {
            // What a leftover `vps_` cookie looks like after the phase-3 deploy:
            // presenting it would fail verification anyway, and one renewal
            // turns it into a real session.
            setSessionCookie('vps_leftover_from_before_the_deploy');
            getData.mockResolvedValue({ id: 'uid-abc', phoneNumber: null });
            refreshSucceedsWith();

            const adapter = new SessionTokenAuthAdapter();
            await adapter.whenReady();

            expect(postData).toHaveBeenCalledWith('/auth/session/refresh', undefined);
            expect(adapter.getState().status).toBe('signed-in');
        });
    });
});
