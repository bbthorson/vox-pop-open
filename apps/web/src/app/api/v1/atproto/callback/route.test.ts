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

    it('falls back to CORE_API_BASE_URL when VOXPOP_API_BASE_URL is unset', async () => {
        delete process.env.VOXPOP_API_BASE_URL;
        process.env.CORE_API_BASE_URL = 'http://core-api.test';

        const state = makeState({ uid: 'user-1', handle: 'brad.bsky.social' });
        mockCallback.mockResolvedValue({ session: { did: 'did:plc:abc' }, state });
        fetchMock.mockResolvedValueOnce(
            new Response(JSON.stringify({ success: true, data: null }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            }),
        );

        const req = new NextRequest(`http://localhost/api/v1/atproto/callback?code=abc&state=${state}`);
        await GET(req);

        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('http://core-api.test/api/v1/system/users/user-1/bluesky-identity');
        delete process.env.CORE_API_BASE_URL;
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
});
