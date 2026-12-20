// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { OAuthCallbackError } from '@atproto/oauth-client';
import { MOCK_RATE_LIMITS } from '@/test/api-helpers';
import { cookieHeader, fakeBff, fakePds, sessionOk, setCookies } from '@/test/atproto-flow';
import { SIGNED_IN_ACCOUNT_COOKIE, decodeSignedInAccount } from '@/lib/atproto/recent-accounts';

/**
 * `GET /api/v1/atproto/callback`, run end to end: each sign-in starts on its
 * real authorize route and finishes here, through the real
 * `@bbthorson/atproto-cf-auth` flow. Only the user's authorization server
 * (`fakePds`) and the BFF's system endpoints (`fakeBff`) are stand-ins.
 *
 * The library's own checks (state, nonce, redirect URI) are tested in the
 * library; what is pinned here is Vox Pop's half: what a completed sign-in does
 * for each flow, and where each failure sends the browser.
 */

vi.mock('server-only', () => ({}));
vi.mock('@vox-pop/bff-client/config/app', () => ({
    APP_CONFIG: { BASE_URL: 'https://voxpop.app', PUBLIC_BASE_URL: 'https://voxpop.audio', NAME: 'VoxPop' },
}));
vi.mock('@vox-pop/bff-client/logger', () => ({
    default: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
    correlationId: () => 'test-req-id',
}));
vi.mock('@vox-pop/bff-client/rate-limit', () => ({
    rateLimit: vi.fn(async () => null),
    RATE_LIMITS: MOCK_RATE_LIMITS,
}));

import { GET } from './route';
import { POST as authorizeLogin } from '../authorize-login/route';
import { POST as authorizeResponder } from '../authorize-responder/route';
import { POST as authorizeResponderLink } from '../authorize-responder-link/route';

const VERIFIER = 'aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5bC7dE9f';
const RETURN_TO = '/@creator/3mi5a5dynk2n3?pending=pend_abc';

beforeEach(() => {
    vi.stubEnv('VOXPOP_API_BASE_URL', 'http://bff.test');
    vi.stubEnv('SYSTEM_AUTH_TOKEN_WEB', 'test-system-token');
    vi.stubEnv('SESSION_ENCRYPTION_KEY', 'test-session-encryption-key-of-some-length');
});

/** Start a creator sign-in the way the widget does; returns the browser's cookies. */
async function startLogin(handle = 'brad.bsky.social'): Promise<string> {
    const res = await authorizeLogin(
        new NextRequest('https://voxpop.app/api/v1/atproto/authorize-login', {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin: 'https://voxpop.app' },
            body: JSON.stringify({ handle }),
        }),
    );
    expect(res.status).toBe(200);
    return cookieHeader(res);
}

/** Start a replier's sign-in the way apps/public's form does. */
async function startResponder(): Promise<Response> {
    return authorizeResponder(
        new NextRequest('https://voxpop.app/api/v1/atproto/authorize-responder', {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ handle: 'r.bsky.social', verifier: VERIFIER, returnTo: RETURN_TO }).toString(),
        }),
    );
}

function callback(cookie?: string, host = 'voxpop.app'): Promise<Response> {
    return GET(
        new NextRequest(`https://${host}/api/v1/atproto/callback?code=abc&state=s&iss=https%3A%2F%2Fbsky.social`, {
            headers: cookie ? { cookie } : {},
        }),
    );
}

describe('creator sign-in', () => {
    it('completes the login server-side and lands the user on /, signed in', async () => {
        fakePds();
        const bff = fakeBff();
        const res = await callback(await startLogin());

        expect(res.headers.get('location')).toBe('https://voxpop.app/');
        const cookies = setCookies(res);
        // Readable by design: `authenticatedApi` builds its Bearer header from it.
        expect(cookies['__session']?.value).toBe('session-jwt-val');
        expect(cookies['__session']?.attributes).not.toContain('httponly');
        // The renewal credential stays out of script's reach.
        expect(cookies['vp_refresh']?.value).toBe('vpr_refresh123');
        expect(cookies['vp_refresh']?.attributes).toContain('httponly');
        expect(bff.callsTo('/system/atproto/signin')).toHaveLength(1);
    });

    it('sends the verified DID and resolved handle to signin, and no DID to the mint', async () => {
        // The DID reaches the BFF only through `/system/atproto/signin`, which
        // stores it on the account; the mint reads it back from there. A DID on
        // the mint body is what would make `requireAdmin()`'s proof of the OAuth
        // path forgeable by anything holding the system token.
        fakePds('did:plc:abc', 'brad.bsky.social');
        const bff = fakeBff();
        await callback(await startLogin('Brad.bsky.social'));

        expect(bff.callsTo('/system/atproto/signin')[0]?.body).toEqual({ did: 'did:plc:abc', handle: 'brad.bsky.social' });
        expect(bff.callsTo('/system/auth/session')[0]?.body).toEqual({ uid: 'u1', audience: 'creator' });
    });

    it('keeps nothing that can act on the account: the OAuth tokens are revoked', async () => {
        const { signOut } = fakePds();
        fakeBff();
        await callback(await startLogin());
        expect(signOut).toHaveBeenCalled();
    });

    it('names the account that signed in, for /login to remember', async () => {
        fakePds('did:plc:abc', 'brad.bsky.social');
        fakeBff();
        const res = await callback(await startLogin());

        const marker = setCookies(res)[SIGNED_IN_ACCOUNT_COOKIE];
        expect(marker?.attributes).not.toContain('httponly');
        expect(marker?.attributes).toContain('max-age=300');
        expect(decodeSignedInAccount(marker?.value ?? '')).toEqual({
            did: 'did:plc:abc',
            handle: 'brad.bsky.social',
        });
    });

    it('refuses a callback in a browser that did not start the sign-in', async () => {
        // Login CSRF (RFC 6749 § 10.12): a callback URL held by an attacker
        // must not sign a victim in as the attacker.
        fakePds();
        const bff = fakeBff();
        await startLogin();
        const res = await callback(/* no nonce cookie */);

        expect(res.headers.get('location')).toBe('https://voxpop.app/login?error=atproto_state_mismatch');
        expect(setCookies(res)['__session']).toBeUndefined();
        expect(bff.callsTo('/system/atproto/signin')).toHaveLength(0);
    });

    it("passes the BFF's refusal through, without minting", async () => {
        fakePds();
        const bff = fakeBff({
            signin: () =>
                new Response(JSON.stringify({ success: false, error: { message: 'disabled', code: 'account_disabled' } }), {
                    status: 403,
                }),
        });
        const res = await callback(await startLogin());

        expect(res.headers.get('location')).toMatch(/^https:\/\/voxpop\.app\/login\?error=atproto_/);
        expect(bff.callsTo('/system/auth/session')).toHaveLength(0);
        expect(setCookies(res)['__session']).toBeUndefined();
        expect(setCookies(res)[SIGNED_IN_ACCOUNT_COOKIE]).toBeUndefined();
    });

    it('refuses the login when the issuer omits a credential, leaving none behind', async () => {
        // A session with no refresh token dies silently in 15 minutes.
        fakePds();
        fakeBff({ session: () => sessionOk({ refreshToken: undefined, refreshExpiresAt: undefined }) });
        const res = await callback(await startLogin());

        expect(res.headers.get('location')).toMatch(/\/login\?error=atproto_/);
        expect(setCookies(res)['__session']).toBeUndefined();
        expect(setCookies(res)['vp_refresh']).toBeUndefined();
    });

    it('sends a cancelled consent back to /login, named', async () => {
        const { callback: pdsCallback } = fakePds();
        fakeBff();
        const cookie = await startLogin();
        pdsCallback.mockRejectedValueOnce(
            new OAuthCallbackError(new URLSearchParams({ error: 'access_denied' }), undefined, JSON.stringify({ c: { mode: 'login' } })),
        );
        const res = await callback(cookie);
        expect(res.headers.get('location')).toBe('https://voxpop.app/login?error=atproto_access_denied');
    });

    it('answers on the dashboard origin whatever Host the callback arrived with', async () => {
        fakePds();
        fakeBff();
        const res = await callback(await startLogin(), 'spoofed.example');
        expect(res.headers.get('location')).toMatch(/^https:\/\/voxpop\.app\//);
    });
});

describe('replier sign-in (capture surface)', () => {
    it('starts unbound, and hands the replier a one-time code on the prompt page', async () => {
        fakePds('did:plc:replier', 'r.bsky.social');
        const bff = fakeBff();
        const started = await startResponder();
        expect(started.status).toBe(303);
        // Bound by the verifier, redeemed on apps/public's origin: no cookie here.
        expect(started.headers.getSetCookie()).toEqual([]);

        const res = await callback(/* no cookie, by design */);

        const location = new URL(res.headers.get('location') ?? '');
        expect(`${location.origin}${location.pathname}${location.search}`).toBe(`https://voxpop.audio${RETURN_TO}`);
        expect(new URLSearchParams(location.hash.slice(1)).get('atproto_code')).toMatch(/^[A-Za-z0-9_-]{40,}$/);
        expect(bff.callsTo('/atproto-handoff/responder/')[0]?.body).toEqual({ uid: 'u1', verifier: VERIFIER });
        // No dashboard session for a replier.
        expect(setCookies(res)['__session']).toBeUndefined();
    });

    it('reports a failed sign-in to the prompt page, not to /login', async () => {
        fakePds();
        fakeBff({ signin: () => new Response('nope', { status: 500 }) });
        await startResponder();
        const res = await callback();

        const location = new URL(res.headers.get('location') ?? '');
        expect(location.origin).toBe('https://voxpop.audio');
        expect(location.hash).toBe('#atproto_error=signin_failed');
    });

    it('reports a cancelled consent to the prompt page too', async () => {
        const { callback: pdsCallback } = fakePds();
        fakeBff();
        await startResponder();
        pdsCallback.mockRejectedValueOnce(
            new OAuthCallbackError(
                new URLSearchParams({ error: 'access_denied' }),
                undefined,
                JSON.stringify({ c: { mode: 'login-responder', verifier: VERIFIER, returnTo: RETURN_TO } }),
            ),
        );
        const res = await callback();
        expect(res.headers.get('location')).toBe(`https://voxpop.audio${RETURN_TO}#atproto_error=access_denied`);
    });
});

describe('replier account linking (link-responder)', () => {
    const TICKET = 'tK9mQ2vX9pL4nR7tW1yB3cD5fG6hJ0aS8dF2gH4jK6l';

    async function startLink(): Promise<Response> {
        return authorizeResponderLink(
            new NextRequest('https://voxpop.app/api/v1/atproto/authorize-responder-link', {
                method: 'POST',
                headers: { 'content-type': 'application/x-www-form-urlencoded' },
                body: new URLSearchParams({
                    handle: 'r.bsky.social',
                    ticket: TICKET,
                    returnTo: RETURN_TO,
                }).toString(),
            }),
        );
    }

    it('links the authenticated DID onto the ticket uid and redirects with atproto_linked', async () => {
        fakePds('did:plc:replier', 'r.bsky.social');
        const bff = fakeBff();
        const started = await startLink();
        expect(started.status).toBe(303);

        const res = await callback();
        expect(res.headers.get('location')).toBe(
            `https://voxpop.audio${RETURN_TO}#atproto_linked=r.bsky.social`,
        );
        const linkCall = bff.callsTo('/api/v1/system/users/phone-u1/bluesky-identity')[0];
        expect(linkCall?.method).toBe('PUT');
        expect(linkCall?.body).toEqual({ did: 'did:plc:replier', handle: 'r.bsky.social' });
    });

    it('redirects with atproto_link_error=already_in_use on 409', async () => {
        fakePds('did:plc:taken', 'taken.bsky.social');
        fakeBff({
            blueskyIdentity: () =>
                new Response(JSON.stringify({ success: false }), {
                    status: 409,
                    headers: { 'content-type': 'application/json' },
                }),
        });
        await startLink();
        const res = await callback();
        expect(res.headers.get('location')).toBe(
            `https://voxpop.audio${RETURN_TO}#atproto_link_error=already_in_use`,
        );
    });
});
