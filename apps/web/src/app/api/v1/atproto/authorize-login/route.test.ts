import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextResponse } from 'next/server';
import { createTestRequest, MOCK_RATE_LIMITS } from '@/test/api-helpers';

/**
 * Tests for `POST /api/v1/atproto/authorize-login`.
 *
 * The focus is the `state` payload, because that is the only thing this route
 * decides: it is what the callback later dispatches on, and for the mobile flow
 * it is what carries the handoff verifier.
 */

vi.mock('server-only', () => ({}));
vi.mock('@vox-pop/bff-client/rate-limit', () => ({
    rateLimit: vi.fn(),
    RATE_LIMITS: MOCK_RATE_LIMITS,
}));

const MOBILE_REDIRECT_URI = 'http://127.0.0.1:3000/api/v1/atproto/callback/mobile';

const mockAuthorize = vi.fn();
vi.mock('@/lib/atproto/client', () => ({
    getAtprotoOAuthClient: () => ({ authorize: mockAuthorize }),
    atprotoMobileRedirectUri: () => MOBILE_REDIRECT_URI,
}));

import { rateLimit, RATE_LIMITS } from '@vox-pop/bff-client/rate-limit';
import { POST } from './route';

const VERIFIER = 'aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5bC7dE9f';

function request(body: unknown) {
    return createTestRequest('/api/v1/atproto/authorize-login', { method: 'POST', body });
}

/** The options object the route handed to `client.authorize`. */
function capturedOptions(): Record<string, unknown> {
    const [, options] = mockAuthorize.mock.calls[0];
    return options as Record<string, unknown>;
}

/** Decode the `state` the route handed to `client.authorize`. */
function capturedState(): Record<string, unknown> {
    return JSON.parse(Buffer.from(capturedOptions().state as string, 'base64url').toString());
}

describe('POST /api/v1/atproto/authorize-login', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(rateLimit).mockResolvedValue(null);
        mockAuthorize.mockResolvedValue(new URL('https://bsky.social/oauth/authorize?x=1'));
    });

    it('applies RATE_LIMITS.auth', async () => {
        const req = request({ handle: 'brad.bsky.social' });
        await POST(req);
        expect(rateLimit).toHaveBeenCalledWith(req, RATE_LIMITS.auth);
    });

    it('returns the authorization URL', async () => {
        const res = await POST(request({ handle: 'brad.bsky.social' }));

        expect(res.status).toBe(200);
        expect(await res.json()).toMatchObject({
            data: { url: 'https://bsky.social/oauth/authorize?x=1' },
        });
    });

    it("encodes mode 'login' for the web flow", async () => {
        await POST(request({ handle: 'brad.bsky.social' }));

        expect(capturedState()).toEqual({ mode: 'login', handle: 'brad.bsky.social' });
    });

    it("encodes mode 'login-mobile' with the verifier when client is mobile", async () => {
        await POST(request({ handle: 'brad.bsky.social', client: 'mobile', verifier: VERIFIER }));

        expect(capturedState()).toEqual({
            mode: 'login-mobile',
            handle: 'brad.bsky.social',
            verifier: VERIFIER,
        });
    });

    it('authorizes the mobile flow against the mobile redirect URI', async () => {
        await POST(request({ handle: 'brad.bsky.social', client: 'mobile', verifier: VERIFIER }));

        expect(capturedOptions().redirect_uri).toBe(MOBILE_REDIRECT_URI);
    });

    it('leaves redirect_uri unset for the web flow', async () => {
        // Unset, not merely different: the library falls back to
        // `redirect_uris[0]`, so passing nothing is what keeps the browser flow
        // on the path it already shipped with.
        await POST(request({ handle: 'brad.bsky.social' }));

        expect(capturedOptions()).not.toHaveProperty('redirect_uri');
    });

    it('never leaks the verifier into the web flow state', async () => {
        // A caller can pass a verifier without `client: 'mobile'`; it must be
        // ignored rather than silently ride along into a cookie-based login.
        await POST(request({ handle: 'brad.bsky.social', verifier: VERIFIER }));

        expect(capturedState()).not.toHaveProperty('verifier');
    });

    it('400s a mobile flow with no verifier — the exchange could never complete', async () => {
        const res = await POST(request({ handle: 'brad.bsky.social', client: 'mobile' }));

        expect(res.status).toBe(400);
        expect(mockAuthorize).not.toHaveBeenCalled();
    });

    it('400s a short verifier', async () => {
        const res = await POST(
            request({ handle: 'brad.bsky.social', client: 'mobile', verifier: 'short' }),
        );

        expect(res.status).toBe(400);
        expect(mockAuthorize).not.toHaveBeenCalled();
    });

    it('400s a missing handle', async () => {
        const res = await POST(request({}));
        expect(res.status).toBe(400);
    });

    it('502s when the PDS lookup fails', async () => {
        mockAuthorize.mockRejectedValue(new Error('handle not found'));

        const res = await POST(request({ handle: 'nope.bsky.social' }));

        expect(res.status).toBe(502);
    });

    it('returns the rate-limit response without starting a flow', async () => {
        vi.mocked(rateLimit).mockResolvedValue(
            NextResponse.json({ error: 'Too many requests' }, { status: 429 }),
        );

        const res = await POST(request({ handle: 'brad.bsky.social' }));

        expect(res.status).toBe(429);
        expect(mockAuthorize).not.toHaveBeenCalled();
    });
});
