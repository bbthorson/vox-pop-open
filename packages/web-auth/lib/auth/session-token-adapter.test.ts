import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ApiError } from '@vox-pop/web-api/client';
import { SessionTokenAuthAdapter, BROWSER_TOKEN_COOKIE } from './session-token-adapter';

/**
 * `SessionTokenAuthAdapter` shipped with no tests, which is how apps/web went
 * out with a login page whose only button could not start a sign-in: identity
 * phase 1 swapped this adapter in for the Firebase one and left `signIn`
 * returning a hard error, so `BlueskyLoginWidget` showed "Could not start
 * Bluesky sign-in" on every attempt. These cover the contract that widget and
 * the authenticated API transport actually depend on.
 */

const { getData, postData } = vi.hoisted(() => ({ getData: vi.fn(), postData: vi.fn() }));

vi.mock('@vox-pop/web-api/client', async () => {
    const actual = await vi.importActual<typeof import('@vox-pop/web-api/client')>(
        '@vox-pop/web-api/client',
    );
    return { ...actual, api: { ...actual.api, getData, postData } };
});

function clearCookies() {
    for (const pair of document.cookie.split(';')) {
        const name = pair.split('=')[0]?.trim();
        if (name) document.cookie = `${name}=; Max-Age=0; path=/`;
    }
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
            document.cookie = `${BROWSER_TOKEN_COOKIE}=vps_tok; path=/`;
            getData.mockResolvedValueOnce({ id: 'uid-abc', phoneNumber: '+15558675309' });
            const adapter = new SessionTokenAuthAdapter();

            await adapter.whenReady();

            expect(getData).toHaveBeenCalledWith('/users/me', {
                headers: { Authorization: 'Bearer vps_tok' },
            });
            expect(adapter.getState()).toEqual({
                status: 'signed-in',
                user: { uid: 'uid-abc', phoneNumber: '+15558675309' },
            });
        });

        it('clears the stale cookie on 401 rather than failing every later call', async () => {
            document.cookie = `${BROWSER_TOKEN_COOKIE}=vps_revoked; path=/`;
            getData.mockRejectedValueOnce(new ApiError(401, 'Unauthorized'));
            const adapter = new SessionTokenAuthAdapter();

            await adapter.whenReady();

            expect(adapter.getState()).toEqual({ status: 'signed-out' });
            expect(document.cookie).not.toContain(BROWSER_TOKEN_COOKIE);
        });

        it('keeps the credential when the identity check fails on the network', async () => {
            // Dropping the user to /login because one request failed offline is
            // a worse answer than keeping the session for the next call.
            document.cookie = `${BROWSER_TOKEN_COOKIE}=vps_tok; path=/`;
            getData.mockRejectedValueOnce(new Error('network down'));
            const adapter = new SessionTokenAuthAdapter();

            await adapter.whenReady();

            expect(document.cookie).toContain(BROWSER_TOKEN_COOKIE);
            const token = await adapter.getToken();
            expect(token).toEqual({ ok: true, value: 'vps_tok' });
        });
    });
});
