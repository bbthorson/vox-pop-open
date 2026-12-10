// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextResponse } from 'next/server';
import { createTestRequest, MOCK_RATE_LIMITS } from '@/test/api-helpers';
import { fakeBff, fakePds, PDS_AUTHORIZE_URL, setCookies } from '@/test/atproto-flow';

/**
 * Tests for `POST /api/v1/atproto/authorize-login`.
 *
 * Both flows run on the real `@bbthorson/atproto-cf-auth`, with the user's
 * authorization server and the BFF stood in for (`test/atproto-flow.ts`); the
 * callbacks' halves are tested end to end in `../callback/route.test.ts` and
 * `../callback/mobile/route.test.ts`.
 */

vi.mock('server-only', () => ({}));
vi.mock('@vox-pop/bff-client/config/app', () => ({
    APP_CONFIG: { BASE_URL: 'https://voxpop.app', PUBLIC_BASE_URL: 'https://voxpop.audio', NAME: 'VoxPop' },
}));
vi.mock('@vox-pop/bff-client/rate-limit', () => ({
    rateLimit: vi.fn(),
    RATE_LIMITS: MOCK_RATE_LIMITS,
}));

const MOBILE_REDIRECT_URI = 'https://voxpop.app/api/v1/atproto/callback/mobile';

import { rateLimit, RATE_LIMITS } from '@vox-pop/bff-client/rate-limit';
import { POST } from './route';

const VERIFIER = 'aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5bC7dE9f';

function request(body: unknown) {
    return createTestRequest('https://voxpop.app/api/v1/atproto/authorize-login', { method: 'POST', body });
}

beforeEach(() => {
    vi.stubEnv('VOXPOP_API_BASE_URL', 'http://bff.test');
    vi.stubEnv('SYSTEM_AUTH_TOKEN_WEB', 'test-system-token');
    vi.stubEnv('SESSION_ENCRYPTION_KEY', 'test-session-encryption-key-of-some-length');
    vi.mocked(rateLimit).mockResolvedValue(null);
});

describe('POST /api/v1/atproto/authorize-login — browser', () => {
    it('applies RATE_LIMITS.auth', async () => {
        fakePds();
        fakeBff();
        const req = request({ handle: 'brad.bsky.social' });
        await POST(req);
        expect(rateLimit).toHaveBeenCalledWith(req, RATE_LIMITS.auth);
    });

    it('returns the authorization URL, for the normalised handle', async () => {
        const { authorize } = fakePds();
        fakeBff();
        const res = await POST(request({ handle: '@Brad.bsky.social' }));

        expect(res.status).toBe(200);
        expect(await res.json()).toMatchObject({ data: { url: PDS_AUTHORIZE_URL } });
        expect(authorize).toHaveBeenCalledWith('brad.bsky.social', expect.objectContaining({ scope: 'atproto' }));
    });

    it('ties the callback to this browser with an HttpOnly, SameSite=Lax nonce cookie', async () => {
        fakePds();
        fakeBff();
        const res = await POST(request({ handle: 'brad.bsky.social' }));

        const nonce = setCookies(res)['bsky_auth_nonce'];
        expect(nonce?.value.length).toBeGreaterThanOrEqual(32);
        expect(nonce?.attributes).toContain('httponly');
        // `Lax`, never `Strict`: the callback arrives as a top-level cross-site
        // redirect from the user's PDS, which `Strict` would withhold it on.
        expect(nonce?.attributes).toContain('samesite=lax');
        expect(nonce?.attributes).toContain('path=/api/v1/atproto');
    });

    it('mints a different nonce every time', async () => {
        fakePds();
        fakeBff();
        const first = setCookies(await POST(request({ handle: 'brad.bsky.social' })))['bsky_auth_nonce'];
        const second = setCookies(await POST(request({ handle: 'brad.bsky.social' })))['bsky_auth_nonce'];
        expect(first?.value).not.toBe(second?.value);
    });

    it('sends the PDS only a random state key: the flow and its nonce stay server-side', async () => {
        const { authorize } = fakePds();
        fakeBff();
        await POST(request({ handle: 'brad.bsky.social', verifier: VERIFIER }));

        // The library hands the PDS client its own appState; what travels is a
        // random key. The verifier a caller passes without `client: 'mobile'`
        // is ignored rather than ridden along.
        const options = authorize.mock.calls[0]?.[1] as { state: string };
        const appState: unknown = JSON.parse(options.state);
        expect(appState).toMatchObject({ c: { mode: 'login' } });
        expect(JSON.stringify(appState)).not.toContain(VERIFIER);
    });

    it('authorizes against the browser redirect URI', async () => {
        const { authorize } = fakePds();
        fakeBff();
        await POST(request({ handle: 'brad.bsky.social' }));
        expect(authorize).toHaveBeenCalledWith(
            'brad.bsky.social',
            expect.objectContaining({ redirect_uri: 'https://voxpop.app/api/v1/atproto/callback' }),
        );
    });

    it('400s a missing or malformed handle', async () => {
        fakePds();
        fakeBff();
        expect((await POST(request({}))).status).toBe(400);
        expect((await POST(request({ handle: 'not a handle' }))).status).toBe(400);
    });

    it('502s when the authorization server will not start the flow', async () => {
        const { authorize } = fakePds();
        fakeBff();
        authorize.mockRejectedValue(new Error('PAR failed: 503'));
        expect((await POST(request({ handle: 'nope.bsky.social' }))).status).toBe(502);
    });

    // An unresolvable handle is a typo, not an upstream outage: answering 502
    // made the browser console read like Bluesky was down.
    it('400s an unresolvable handle, and names it', async () => {
        const { authorize } = fakePds();
        fakeBff();
        authorize.mockRejectedValue(new Error('Failed to resolve identity: nope.bsky.social'));

        const res = await POST(request({ handle: 'nope.bsky.social' }));

        expect(res.status).toBe(400);
        const body = await res.json();
        expect(body.error.code).toBe('handle-not-found');
        expect(body.error.message).toContain('nope.bsky.social');
    });

    // `bsky.app` is the website you visit, `bsky.social` is what handles end in.
    it('suggests .bsky.social when the handle ends in .bsky.app', async () => {
        const { authorize } = fakePds();
        fakeBff();
        authorize.mockRejectedValue(new Error('Failed to resolve identity: bbthorson.bsky.app'));

        const body = await (await POST(request({ handle: 'bbthorson.bsky.app' }))).json();
        expect(body.error.message).toContain('bbthorson.bsky.social');
    });

    it('returns the rate-limit response without starting a flow', async () => {
        const { authorize } = fakePds();
        vi.mocked(rateLimit).mockResolvedValue(NextResponse.json({ error: 'Too many requests' }, { status: 429 }));

        const res = await POST(request({ handle: 'brad.bsky.social' }));

        expect(res.status).toBe(429);
        expect(authorize).not.toHaveBeenCalled();
    });
});

describe('POST /api/v1/atproto/authorize-login — apps/mobile', () => {
    const mobileBody = { handle: 'brad.bsky.social', client: 'mobile', verifier: VERIFIER };

    it('keeps mode and verifier in the flow, against the mobile redirect URI', async () => {
        const { authorize } = fakePds();
        fakeBff();
        const res = await POST(request(mobileBody));

        expect(await res.json()).toMatchObject({ data: { url: PDS_AUTHORIZE_URL } });
        const options = authorize.mock.calls[0]?.[1] as { state: string; redirect_uri: string };
        expect(JSON.parse(options.state)).toMatchObject({
            c: { mode: 'login-mobile', verifier: VERIFIER },
            p: '/callback/mobile',
        });
        expect(options.redirect_uri).toBe(MOBILE_REDIRECT_URI);
    });

    it('sets no nonce cookie: the flow is bound by its verifier instead', async () => {
        // The app authorizes from its own fetch client and completes in an
        // in-app browser: two cookie jars, so a cookie written here would not be
        // present at the callback.
        const { authorize } = fakePds();
        fakeBff();
        const res = await POST(request(mobileBody));
        expect(res.headers.getSetCookie()).toEqual([]);
        expect(JSON.parse((authorize.mock.calls[0]?.[1] as { state: string }).state)).not.toHaveProperty('n');
    });

    it('400s a mobile flow with no verifier, or a short one — the exchange could never complete', async () => {
        const { authorize } = fakePds();
        expect((await POST(request({ handle: 'brad.bsky.social', client: 'mobile' }))).status).toBe(400);
        expect((await POST(request({ ...mobileBody, verifier: 'short' }))).status).toBe(400);
        expect(authorize).not.toHaveBeenCalled();
    });

    it('400s an unresolvable handle, and names it', async () => {
        const { authorize } = fakePds();
        fakeBff();
        authorize.mockRejectedValue(new Error('Failed to resolve identity: nope.bsky.social'));
        const res = await POST(request({ ...mobileBody, handle: 'nope.bsky.social' }));
        expect(res.status).toBe(400);
        expect((await res.json()).error.code).toBe('handle-not-found');
    });
});
