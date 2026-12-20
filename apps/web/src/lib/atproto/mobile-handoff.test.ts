// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
    MOBILE_DEEP_LINK,
    deepLinkRedirect,
    signInWithAtprotoDid,
    mintMobileSession,
    storeHandoffCode,
} from './mobile-handoff';

describe('deepLinkRedirect', () => {
    it('returns a 302 to the hardcoded mobile deep link with encoded params', () => {
        const res = deepLinkRedirect({ code: 'abc', error: 'access denied' });
        expect(res.status).toBe(302);
        expect(res.headers.get('location')).toBe(`${MOBILE_DEEP_LINK}?code=abc&error=access+denied`);
    });
});

describe('mobile-handoff BFF system calls', () => {
    beforeEach(() => {
        vi.stubEnv('VOXPOP_API_BASE_URL', 'https://api.voxpop.test');
        vi.stubEnv('SYSTEM_AUTH_TOKEN_WEB', 'test-system-secret-1234567890');
    });

    it('signInWithAtprotoDid handles misconfig, success, upstream rejection, and transport error', async () => {
        vi.stubEnv('VOXPOP_API_BASE_URL', undefined);
        expect(await signInWithAtprotoDid('did:plc:1', 'alice.bsky.social')).toEqual({
            ok: false,
            reason: 'misconfig',
        });

        vi.stubEnv('VOXPOP_API_BASE_URL', 'https://api.voxpop.test');
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => new Response(JSON.stringify({ success: true, data: { uid: 'u-42' } }), { status: 200 })),
        );
        expect(await signInWithAtprotoDid('did:plc:1', 'alice.bsky.social')).toEqual({ ok: true, uid: 'u-42' });

        vi.stubGlobal('fetch', vi.fn(async () => new Response('forbidden', { status: 403 })));
        expect(await signInWithAtprotoDid('did:plc:1', 'alice.bsky.social')).toEqual({
            ok: false,
            reason: 'upstream_403',
        });

        vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('timeout'); }));
        expect(await signInWithAtprotoDid('did:plc:1', 'alice.bsky.social')).toEqual({
            ok: false,
            reason: 'transport',
        });
    });

    it('signInWithAtprotoDid sends the handle when there is one, and only the DID when it did not verify', async () => {
        const fetchMock = vi.fn(
            async (_url: RequestInfo | URL, _init?: RequestInit) =>
                new Response(JSON.stringify({ success: true, data: { uid: 'u-42' } }), { status: 200 }),
        );
        vi.stubGlobal('fetch', fetchMock);

        await signInWithAtprotoDid('did:plc:1', 'alice.bsky.social');
        await signInWithAtprotoDid('did:web:alice.example.com', '');

        const bodies = fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
        expect(bodies).toEqual([
            { did: 'did:plc:1', handle: 'alice.bsky.social' },
            { did: 'did:web:alice.example.com' },
        ]);
    });

    it('mintMobileSession enforces all four credentials or fails with mint_shape', async () => {
        const fullCreds = {
            accessToken: 'jwt-1',
            accessExpiresAt: '2026-11-23T16:00:00.000Z',
            refreshToken: 'vpr_1',
            refreshExpiresAt: '2026-12-23T16:00:00.000Z',
        };
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => new Response(JSON.stringify({ success: true, data: fullCreds }), { status: 200 })),
        );
        expect(await mintMobileSession('u-42')).toEqual({ ok: true, ...fullCreds });

        vi.stubGlobal(
            'fetch',
            vi.fn(
                async () =>
                    new Response(
                        JSON.stringify({ success: true, data: { accessToken: 'jwt-1', refreshToken: '' } }),
                        { status: 200 },
                    ),
            ),
        );
        expect(await mintMobileSession('u-42')).toEqual({ ok: false, reason: 'mint_shape' });
    });

    it('storeHandoffCode PUTs the credential set + verifier and returns a base64url code', async () => {
        const fetchMock = vi.fn(async () => new Response(JSON.stringify({ success: true }), { status: 200 }));
        vi.stubGlobal('fetch', fetchMock);

        const entry = {
            uid: 'u-42',
            accessToken: 'jwt-1',
            accessExpiresAt: '2026-11-23T16:00:00.000Z',
            refreshToken: 'vpr_1',
            refreshExpiresAt: '2026-12-23T16:00:00.000Z',
        };
        const res = await storeHandoffCode(entry, 'pkce-verifier');
        expect(res.ok).toBe(true);
        expect(res.code).toMatch(/^[A-Za-z0-9_-]{40,}$/);

        const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
        expect(url).toBe(`https://api.voxpop.test/api/v1/system/atproto-handoff/${res.code}`);
        expect(init.method).toBe('PUT');
        expect(JSON.parse(String(init.body))).toEqual({ ...entry, verifier: 'pkce-verifier' });
    });
});
