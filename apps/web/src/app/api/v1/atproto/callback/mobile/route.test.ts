import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

/**
 * Tests for `GET /api/v1/atproto/callback/mobile`.
 *
 * The property under test is narrow but the entire reason this route exists:
 * **every exit is a 302 to `voxpop://auth/callback`**, including the failure
 * modes. The shared callback cannot guarantee that — it only learns the client
 * is mobile after `client.callback()` resolves, so a throw from inside that call
 * escapes to a web redirect and strands the app's in-app browser.
 */

vi.mock('server-only', () => ({}));
vi.mock('@vox-pop/bff-client/config/app', () => ({
    APP_CONFIG: { BASE_URL: 'https://voxpop.app' },
}));
vi.mock('@vox-pop/bff-client/logger', () => ({
    default: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
    correlationId: () => 'test-req-id',
}));

const MOBILE_REDIRECT_URI = 'https://voxpop.app/api/v1/atproto/callback/mobile';

const mockCallback = vi.fn();
vi.mock('@/lib/atproto/client', () => ({
    getAtprotoOAuthClient: () => ({ callback: mockCallback }),
    atprotoMobileRedirectUri: () => MOBILE_REDIRECT_URI,
    resolveAtprotoBaseUrl: () => 'https://voxpop.app',
}));

const originalFetch = global.fetch;
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
    process.env.VOXPOP_API_BASE_URL = 'http://bff.test';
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

const VERIFIER = 'aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5bC7dE9f';

function makeState(payload: Record<string, unknown>): string {
    return Buffer.from(JSON.stringify({ mode: 'login-mobile', ...payload })).toString('base64url');
}

function signinOk(uid = 'u1'): Response {
    return new Response(JSON.stringify({ success: true, data: { uid, isNewUser: false } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
    });
}

/**
 * A 200 from `POST /system/auth/session` — the collapsed issuer, which returns
 * every credential a login produces in one response. Since collapse phase 3c
 * that is the JWT pair and nothing else; the mobile callback parks it whole.
 */
function sessionOk(): Response {
    return new Response(
        JSON.stringify({
            success: true,
            data: {
                accessToken: 'jwt-access-abc',
                accessExpiresAt: '2026-08-12T00:15:00.000Z',
                refreshToken: 'vpr_refresh-abc',
                refreshExpiresAt: '2026-08-17T00:00:00.000Z',
                audience: 'creator',
            },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
}

function handoffOk(): Response {
    return new Response(JSON.stringify({ success: true, data: null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
    });
}

/** The three system calls a successful mobile callback makes, in order. */
function happyPath(): void {
    fetchMock
        .mockResolvedValueOnce(signinOk())
        .mockResolvedValueOnce(sessionOk())
        .mockResolvedValueOnce(handoffOk());
}

function request(query: string): NextRequest {
    return new NextRequest(`http://localhost/api/v1/atproto/callback/mobile?${query}`);
}

/** Parse the deep link out of a response, failing loudly if it isn't one. */
function deepLink(res: Response): URL {
    expect(res.status).toBe(302);
    const location = res.headers.get('location') ?? '';
    expect(location.startsWith('voxpop://auth/callback?')).toBe(true);
    return new URL(location);
}

describe('GET /api/v1/atproto/callback/mobile', () => {
    it('deep-links the one-time code on success', async () => {
        const state = makeState({ handle: 'brad.bsky.social', verifier: VERIFIER });
        mockCallback.mockResolvedValue({ session: { did: 'did:plc:abc' }, state });
        happyPath();

        const url = deepLink(await GET(request(`code=abc&state=${state}`)));

        expect(url.searchParams.get('code')).toBeTruthy();
        expect(url.searchParams.get('error')).toBeNull();
    });

    it('exchanges the code against the mobile redirect URI', async () => {
        // Caught live against bsky.social: the library does NOT persist the
        // authorizing redirect URI, so omitting it here makes `exchangeCode`
        // fall back to `redirect_uris[0]` (the browser URI) and the PDS rejects
        // the whole exchange with `invalid_grant`. Passing it at authorize time
        // is not enough — it is needed at both ends.
        const state = makeState({ handle: 'brad.bsky.social', verifier: VERIFIER });
        mockCallback.mockResolvedValue({ session: { did: 'did:plc:abc' }, state });
        happyPath();

        await GET(request(`code=abc&state=${state}`));

        const [, options] = mockCallback.mock.calls[0];
        expect((options as { redirect_uri?: string })?.redirect_uri).toBe(MOBILE_REDIRECT_URI);
    });

    it('never sends the verifier to the app', async () => {
        // The verifier is what authorises redemption. If it rode the deep link,
        // an app that hijacked the voxpop:// scheme could redeem the code and
        // the whole binding would be worthless.
        const state = makeState({ handle: 'brad.bsky.social', verifier: VERIFIER });
        mockCallback.mockResolvedValue({ session: { did: 'did:plc:abc' }, state });
        happyPath();

        const res = await GET(request(`code=abc&state=${state}`));

        expect(res.headers.get('location')).not.toContain(VERIFIER);
    });

    it('deep-links an error when client.callback() throws', async () => {
        // The regression this route was created for. An expired or already
        // consumed authorization session used to escape to a 307 at an https
        // page, which an in-app browser cannot hand back to the app.
        mockCallback.mockRejectedValue(new Error('Unknown authorization session "abc"'));

        const url = deepLink(await GET(request('code=abc&state=xyz')));

        expect(url.searchParams.get('error')).toBe('invalid_session');
    });

    it('does not leak the internal error message to the app', async () => {
        mockCallback.mockRejectedValue(new Error('connect ECONNREFUSED 10.0.0.5:8091'));

        const res = await GET(request('code=abc&state=xyz'));

        expect(res.headers.get('location')).not.toContain('ECONNREFUSED');
    });

    it('reports a user-denied consent as cancelled, without calling the PDS', async () => {
        const url = deepLink(await GET(request('error=access_denied')));

        expect(url.searchParams.get('error')).toBe('cancelled');
        expect(mockCallback).not.toHaveBeenCalled();
    });

    it('deep-links an error when state carries no verifier', async () => {
        const state = makeState({ handle: 'brad.bsky.social' });
        mockCallback.mockResolvedValue({ session: { did: 'did:plc:abc' }, state });

        const url = deepLink(await GET(request(`code=abc&state=${state}`)));

        expect(url.searchParams.get('error')).toBe('missing_verifier');
        // No code should have been minted for a handoff that can't be redeemed.
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('deep-links an error when the BFF signin fails', async () => {
        const state = makeState({ handle: 'brad.bsky.social', verifier: VERIFIER });
        mockCallback.mockResolvedValue({ session: { did: 'did:plc:abc' }, state });
        fetchMock.mockResolvedValueOnce(new Response('nope', { status: 500 }));

        const url = deepLink(await GET(request(`code=abc&state=${state}`)));

        expect(url.searchParams.get('error')).toBe('upstream_500');
    });

    it('sends the verifier to the BFF handoff store, not to the app', async () => {
        const state = makeState({ handle: 'brad.bsky.social', verifier: VERIFIER });
        mockCallback.mockResolvedValue({ session: { did: 'did:plc:abc' }, state });
        happyPath();

        await GET(request(`code=abc&state=${state}`));

        const [url, init] = fetchMock.mock.calls[2];
        expect(String(url)).toContain('/api/v1/system/atproto-handoff/');
        expect((init as RequestInit).method).toBe('PUT');
        const body = JSON.parse((init as RequestInit).body as string);
        expect(body.verifier).toBe(VERIFIER);
        expect(body.accessToken).toBe('jwt-access-abc');
    });

    it('parks the session, and never asks for a Firebase custom token', async () => {
        // Identity phase 4. The app no longer runs the Firebase client SDK, so a
        // custom token would be a credential nothing on the device can redeem —
        // and minting one still costs the `signBlob` grant this migration
        // retired.
        const state = makeState({ handle: 'brad.bsky.social', verifier: VERIFIER });
        mockCallback.mockResolvedValue({ session: { did: 'did:plc:abc' }, state });
        happyPath();

        await GET(request(`code=abc&state=${state}`));

        const [signinUrl, signinInit] = fetchMock.mock.calls[0];
        expect(String(signinUrl)).toContain('/api/v1/system/atproto/signin');
        expect(JSON.parse((signinInit as RequestInit).body as string)).not.toHaveProperty(
            'mintCustomToken',
        );

        // The collapsed issuer, not the deprecated `/browser-session` — one
        // endpoint mints every credential a login produces (collapse phase 1).
        const [sessionUrl, sessionInit] = fetchMock.mock.calls[1];
        expect(String(sessionUrl)).toContain('/api/v1/system/auth/session');
        expect(JSON.parse((sessionInit as RequestInit).body as string)).toEqual({
            uid: 'u1',
            audience: 'creator',
            // `native` buys a 30-day idle refresh family rather than the
            // browser's 5 — parity with the `vps_` token this replaced, since
            // re-signing in here means the whole OAuth ceremony again.
            client: 'native',
        });
    });

    it('parks the JWT pair, and no opaque credential beside it', async () => {
        // Collapse phase 3c. The app redeems `accessToken` now, so parking a
        // `vps_` bearer too would mean minting a 30-day credential nothing
        // reads.
        const state = makeState({ handle: 'brad.bsky.social', verifier: VERIFIER });
        mockCallback.mockResolvedValue({ session: { did: 'did:plc:abc' }, state });
        happyPath();

        await GET(request(`code=abc&state=${state}`));

        const [, handoffInit] = fetchMock.mock.calls[2];
        const parked = JSON.parse((handoffInit as RequestInit).body as string);
        expect(parked).toMatchObject({
            uid: 'u1',
            accessToken: 'jwt-access-abc',
            refreshToken: 'vpr_refresh-abc',
        });
        expect(parked).not.toHaveProperty('credential');
    });

    it('fails the login when the issuer returns no opaque token', async () => {
        // The app in the field carries `credential`. A response missing it is a
        // login the device cannot complete, so it must not deep-link a code that
        // redeems to nothing.
        const state = makeState({ handle: 'brad.bsky.social', verifier: VERIFIER });
        mockCallback.mockResolvedValue({ session: { did: 'did:plc:abc' }, state });
        fetchMock.mockResolvedValueOnce(signinOk()).mockResolvedValueOnce(
            new Response(JSON.stringify({ success: true, data: { accessToken: 'jwt-only' } }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            }),
        );

        const url = deepLink(await GET(request(`code=abc&state=${state}`)));

        expect(url.searchParams.get('error')).toBe('mint_shape');
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('deep-links an error when the session mint fails, without storing a code', async () => {
        const state = makeState({ handle: 'brad.bsky.social', verifier: VERIFIER });
        mockCallback.mockResolvedValue({ session: { did: 'did:plc:abc' }, state });
        fetchMock
            .mockResolvedValueOnce(signinOk())
            .mockResolvedValueOnce(new Response('nope', { status: 503 }));

        const url = deepLink(await GET(request(`code=abc&state=${state}`)));

        expect(url.searchParams.get('error')).toBe('upstream_503');
        // A code parked against no credential is a sign-in that can only fail
        // later, at the point where the user has the least context.
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });
});
