// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { OAuthCallbackError } from '@atproto/oauth-client';
import { MOCK_RATE_LIMITS } from '@/test/api-helpers';
import { fakeBff, fakePds } from '@/test/atproto-flow';

/**
 * `GET /api/v1/atproto/callback/mobile`, run end to end: each sign-in starts on
 * `authorize-login` with `client: 'mobile'` and finishes here, through the real
 * `@bbthorson/atproto-cf-auth` flow. Only the authorization server (`fakePds`)
 * and the BFF's system endpoints (`fakeBff`) are stand-ins.
 *
 * The property under test is the reason this path exists: **every exit is a 302
 * to `voxpop://auth/callback`**, failures included. An in-app browser shown a
 * web page hangs, because `openAuthSessionAsync` resolves only on the deep link.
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
import { POST as authorizeLogin } from '../../authorize-login/route';

const VERIFIER = 'aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5bC7dE9f';
const MOBILE_REDIRECT_URI = 'https://voxpop.app/api/v1/atproto/callback/mobile';

beforeEach(() => {
    vi.stubEnv('VOXPOP_API_BASE_URL', 'http://bff.test');
    vi.stubEnv('SYSTEM_AUTH_TOKEN_WEB', 'test-system-token');
    vi.stubEnv('SESSION_ENCRYPTION_KEY', 'test-session-encryption-key-of-some-length');
});

/** Start a sign-in the way apps/mobile does: its own fetch client, so no cookies come back. */
async function startMobile(): Promise<void> {
    const res = await authorizeLogin(
        new NextRequest('https://voxpop.app/api/v1/atproto/authorize-login', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ handle: 'brad.bsky.social', client: 'mobile', verifier: VERIFIER }),
        }),
    );
    expect(res.status).toBe(200);
    // Bound by the verifier, not a cookie: the in-app browser is another jar.
    expect(res.headers.getSetCookie()).toEqual([]);
}

function callback(query = 'code=abc&state=s&iss=https%3A%2F%2Fbsky.social'): Promise<Response> {
    return GET(new NextRequest(`https://voxpop.app/api/v1/atproto/callback/mobile?${query}`));
}

/** Parse the deep link out of a response, failing loudly if it isn't one. */
function deepLink(res: Response): URL {
    expect(res.status).toBe(302);
    const location = res.headers.get('location') ?? '';
    expect(location.startsWith('voxpop://auth/callback?')).toBe(true);
    return new URL(location);
}

describe('GET /api/v1/atproto/callback/mobile', () => {
    it('deep-links a one-time code on success, and nothing else', async () => {
        fakePds();
        fakeBff();
        await startMobile();

        const res = await callback();
        const url = deepLink(res);

        expect(url.searchParams.get('code')).toMatch(/^[A-Za-z0-9_-]{40,}$/);
        expect(url.searchParams.get('error')).toBeNull();
        // The verifier authorises redemption: on the deep link, an app that
        // hijacked the voxpop:// scheme could redeem the code.
        expect(res.headers.get('location')).not.toContain(VERIFIER);
        // No credential in a cookie either: the only cookie touched is the
        // library's nonce, cleared (empty, Max-Age=0) as on every callback.
        expect(res.headers.getSetCookie().filter((c) => !/=;.*Max-Age=0/.test(c))).toEqual([]);
    });

    it('authorizes and exchanges against the mobile redirect URI', async () => {
        // Caught live against bsky.social: a code is refused (`invalid_grant`)
        // unless the exchange names the redirect URI the authorization did.
        const pds = fakePds();
        fakeBff();
        await startMobile();
        await callback();

        expect(pds.authorize).toHaveBeenCalledWith(
            'brad.bsky.social',
            expect.objectContaining({ redirect_uri: MOBILE_REDIRECT_URI }),
        );
        expect(pds.callback).toHaveBeenCalledWith(expect.any(URLSearchParams), { redirect_uri: MOBILE_REDIRECT_URI });
    });

    it('signs in by DID, mints a native session, and parks it with the verifier', async () => {
        fakePds('did:plc:abc', 'brad.bsky.social');
        const bff = fakeBff();
        await startMobile();
        await callback();

        expect(bff.callsTo('/system/atproto/signin')[0]?.body).toEqual({ did: 'did:plc:abc', handle: 'brad.bsky.social' });
        // `native` buys a 30-day idle refresh family rather than the browser's 5.
        expect(bff.callsTo('/system/auth/session')[0]?.body).toEqual({ uid: 'u1', audience: 'creator', client: 'native' });
        const parked = bff.callsTo('/system/atproto-handoff/')[0];
        expect(parked?.method).toBe('PUT');
        expect(parked?.body).toMatchObject({
            uid: 'u1',
            verifier: VERIFIER,
            accessToken: 'session-jwt-val',
            refreshToken: 'vpr_refresh123',
        });
    });

    it('keeps nothing that can act on the account: the OAuth tokens are revoked', async () => {
        const { signOut } = fakePds();
        fakeBff();
        await startMobile();
        await callback();
        expect(signOut).toHaveBeenCalled();
    });

    it('deep-links invalid_session when the code cannot be exchanged, without leaking why', async () => {
        // The regression this path was created for: an expired or already used
        // authorization session must not escape to an https page.
        const pds = fakePds();
        fakeBff();
        await startMobile();
        pds.callback.mockRejectedValueOnce(new Error('connect ECONNREFUSED 10.0.0.5:8091'));

        const res = await callback();
        expect(deepLink(res).searchParams.get('error')).toBe('invalid_session');
        expect(res.headers.get('location')).not.toContain('ECONNREFUSED');
    });

    it('deep-links flow_mismatch for a callback with no flow behind it at all', async () => {
        // No state the library can read, so no context: the path alone decides.
        fakePds();
        fakeBff();
        const url = deepLink(await callback());
        expect(url.searchParams.get('error')).toBe('flow_mismatch');
    });

    it('reports a refused consent as cancelled, and other PDS errors as pds_error', async () => {
        const pds = fakePds();
        fakeBff();
        await startMobile();
        const state = JSON.stringify({ c: { mode: 'login-mobile', verifier: VERIFIER }, p: '/callback/mobile' });
        pds.callback.mockRejectedValueOnce(new OAuthCallbackError(new URLSearchParams({ error: 'access_denied' }), undefined, state));
        expect(deepLink(await callback('error=access_denied')).searchParams.get('error')).toBe('cancelled');

        pds.callback.mockRejectedValueOnce(new OAuthCallbackError(new URLSearchParams({ error: 'server_error' }), undefined, state));
        expect(deepLink(await callback('error=server_error')).searchParams.get('error')).toBe('pds_error');
    });

    it('names which check failed, so a device failure is diagnosable', async () => {
        const pds = fakePds();
        fakeBff();
        await startMobile();
        const params = new URLSearchParams({ state: 'k', code: 'c' });

        pds.callback.mockRejectedValueOnce(new OAuthCallbackError(params, 'Unknown authorization session "k"'));
        expect(deepLink(await callback('code=c&state=s1')).searchParams.get('error')).toBe('state_unknown');

        pds.callback.mockRejectedValueOnce(new OAuthCallbackError(params, 'Issuer mismatch', 'x'));
        expect(deepLink(await callback('code=c&state=s2')).searchParams.get('error')).toBe('issuer_mismatch');

        // A distinct state per request: a repeat of one would replay the first answer.
        // The token endpoint's refusal arrives wrapped, as OAuthResponseError.
        const refusal = Object.assign(new Error('OAuth "invalid_grant" error'), { error: 'invalid_grant' });
        pds.callback.mockRejectedValueOnce(OAuthCallbackError.from(refusal, params, 'x'));
        expect(deepLink(await callback('code=c&state=s3')).searchParams.get('error')).toBe('token_invalid_grant');
    });

    it('reports a throw on our side, after Bluesky succeeded, as signin_exception', async () => {
        fakePds();
        fakeBff({ signin: () => new Response('not json', { status: 200 }) });
        await startMobile();
        expect(deepLink(await callback()).searchParams.get('error')).toBe('signin_exception');
    });

    it('replays the first answer when the callback is requested twice', async () => {
        // The OAuth client consumes the state on the first request, so without
        // the replay the second answered state_unknown for a sign-in that worked.
        const pds = fakePds();
        const bff = fakeBff();
        await startMobile();

        const first = deepLink(await callback());
        expect(first.searchParams.get('code')).toBeTruthy();

        pds.callback.mockRejectedValueOnce(
            new OAuthCallbackError(new URLSearchParams({ state: 's' }), 'Unknown authorization session "s"'),
        );
        const second = deepLink(await callback());
        expect(second.searchParams.get('code')).toBe(first.searchParams.get('code'));
        // One sign-in, one parked code.
        expect(bff.callsTo('/system/atproto-handoff/')).toHaveLength(1);
    });

    it("passes the BFF's sign-in failure through, minting nothing", async () => {
        fakePds();
        const bff = fakeBff({ signin: () => new Response('nope', { status: 500 }) });
        await startMobile();

        expect(deepLink(await callback()).searchParams.get('error')).toBe('upstream_500');
        expect(bff.callsTo('/system/auth/session')).toHaveLength(0);
    });

    it('stores no code when the session mint fails, or returns no usable credential', async () => {
        // A code parked against no credential is a sign-in that can only fail
        // later, where the user has the least context.
        fakePds();
        let bff = fakeBff({ session: () => new Response('nope', { status: 503 }) });
        await startMobile();
        expect(deepLink(await callback()).searchParams.get('error')).toBe('upstream_503');
        expect(bff.callsTo('/system/atproto-handoff/')).toHaveLength(0);

        bff = fakeBff({
            session: () => new Response(JSON.stringify({ success: true, data: { accessToken: 'jwt-only' } }), { status: 200 }),
        });
        await startMobile();
        expect(deepLink(await callback()).searchParams.get('error')).toBe('mint_shape');
        expect(bff.callsTo('/system/atproto-handoff/')).toHaveLength(0);
    });
});
