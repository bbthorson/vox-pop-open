import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('server-only', () => ({}));
vi.mock('@vox-pop/web-api/config/app', () => ({
    APP_CONFIG: { BASE_URL: 'https://voxpop.app' },
}));
vi.mock('@vox-pop/web-api/logger', () => ({
    default: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
    correlationId: () => 'test-req-id',
}));

const mockCallback = vi.fn();
vi.mock('@/lib/atproto/client', () => ({
    getAtprotoOAuthClient: () => ({
        callback: mockCallback,
    }),
}));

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
function signinOk(customToken = 'custom-token-abc'): Response {
    return new Response(JSON.stringify({ success: true, data: { customToken, uid: 'u1' } }), {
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

        it('stores the token under a fresh code and deep-links it to the app', async () => {
            fetchMock.mockResolvedValueOnce(signinOk()).mockResolvedValueOnce(handoffOk());

            const res = await callWithState(
                makeMobileState({ handle: 'brad.bsky.social', verifier: VERIFIER }),
            );

            expect(res.status).toBe(302);
            const location = res.headers.get('location') ?? '';
            expect(location.startsWith('voxpop://auth/callback?')).toBe(true);

            // The code the app receives must be the one the BFF was told about.
            const code = new URL(location).searchParams.get('code');
            expect(code).toBeTruthy();

            const [handoffUrl, handoffInit] = fetchMock.mock.calls[1];
            expect(handoffUrl).toBe(
                `http://bff.test/api/v1/system/atproto-handoff/${encodeURIComponent(code as string)}`,
            );
            expect((handoffInit as RequestInit).method).toBe('PUT');
            expect(JSON.parse((handoffInit as RequestInit).body as string)).toEqual({
                customToken: 'custom-token-abc',
                verifier: VERIFIER,
            });

            // The custom token itself must never reach the deep link.
            expect(location).not.toContain('custom-token-abc');
        });

        it('ignores a redirect target smuggled into state — the deep link is hardcoded', async () => {
            fetchMock.mockResolvedValueOnce(signinOk()).mockResolvedValueOnce(handoffOk());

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

        it('does not set the web flow\'s pending-token cookie', async () => {
            fetchMock.mockResolvedValueOnce(signinOk()).mockResolvedValueOnce(handoffOk());

            const res = await callWithState(
                makeMobileState({ handle: 'brad.bsky.social', verifier: VERIFIER }),
            );

            // The cookie is unreachable from a native app; leaving one set would
            // park a live custom token in the in-app browser for its lifetime.
            expect(res.cookies.get('__atproto_pending_token')).toBeUndefined();
        });
    });
});
