import { describe, it, expect, vi, beforeEach } from 'vitest';
import { resolveBase, resolveTelephonyBase, isSameOriginPath, api, telephonyApi, ApiError } from './client';

// Since F7 H the ONE browser base is the Vox Pop BFF
// (NEXT_PUBLIC_VOXPOP_API_BASE_URL). It used to be core-api, which is exactly
// what kept that backend alive after every server-side read had moved off it.
describe('resolveBase', () => {
    it('returns the relative /api/v1 path when NEXT_PUBLIC_VOXPOP_API_BASE_URL is undefined', () => {
        expect(resolveBase(undefined)).toBe('/api/v1');
    });

    it('treats an empty-string env var as unset (relative path)', () => {
        expect(resolveBase('')).toBe('/api/v1');
    });

    it('prepends the configured BFF origin to /api/v1', () => {
        expect(resolveBase('https://vox-pop-api.example.com')).toBe(
            'https://vox-pop-api.example.com/api/v1',
        );
    });

    it('does not strip a trailing path from the env var (caller-error documentation)', () => {
        // Documents current behavior: callers should set the bare host,
        // not include /api/v1 themselves. If this assertion ever fails, it
        // means resolveBase grew normalization logic — update the apphosting
        // comment block in lockstep.
        expect(resolveBase('https://vox-pop-api.example.com/api/v1')).toBe(
            'https://vox-pop-api.example.com/api/v1/api/v1',
        );
    });
});

describe('resolveTelephonyBase', () => {
    it('returns empty string (same-origin) when the env var is undefined', () => {
        expect(resolveTelephonyBase(undefined)).toBe('');
    });

    it('treats an empty-string env var as unset (same-origin)', () => {
        expect(resolveTelephonyBase('')).toBe('');
    });

    it('returns the configured origin verbatim (root-mounted, no /api/v1)', () => {
        expect(resolveTelephonyBase('https://telephony.example.com')).toBe(
            'https://telephony.example.com',
        );
    });

    it('strips a single trailing slash so paths concatenate cleanly', () => {
        expect(resolveTelephonyBase('https://telephony.example.com/')).toBe(
            'https://telephony.example.com',
        );
    });

    // The same-origin fallback is a silent 404 in production — every caller
    // reads it as "no data" rather than "misconfigured". Keep the fallback
    // (dev needs it) but make it announce itself in a production build.
    describe('unset in production', () => {
        it('logs an actionable error naming the missing env var', () => {
            vi.stubEnv('NODE_ENV', 'production');
            const spy = vi.spyOn(console, 'error').mockImplementation(() => {});

            expect(resolveTelephonyBase(undefined)).toBe('');

            expect(spy).toHaveBeenCalledOnce();
            expect(spy.mock.calls[0][0]).toContain('NEXT_PUBLIC_TELEPHONY_BASE_URL');
        });

        it('stays quiet when the env var IS set', () => {
            vi.stubEnv('NODE_ENV', 'production');
            const spy = vi.spyOn(console, 'error').mockImplementation(() => {});

            expect(resolveTelephonyBase('https://telephony.example.com')).toBe(
                'https://telephony.example.com',
            );

            expect(spy).not.toHaveBeenCalled();
        });

        it('stays quiet outside production, where same-origin is the dev default', () => {
            vi.stubEnv('NODE_ENV', 'development');
            const spy = vi.spyOn(console, 'error').mockImplementation(() => {});

            expect(resolveTelephonyBase(undefined)).toBe('');

            expect(spy).not.toHaveBeenCalled();
        });
    });
});

describe('isSameOriginPath', () => {
    // /auth/session must always be same-origin (per-origin cookie, see
    // specs/auth-architecture.md § Cross-Origin Topology). Other paths flip
    // with NEXT_PUBLIC_CORE_API_BASE_URL.

    it('returns true for the exact /auth/session path', () => {
        expect(isSameOriginPath('/auth/session')).toBe(true);
    });

    it('returns true for /auth/session sub-paths (future-proof)', () => {
        expect(isSameOriginPath('/auth/session/refresh')).toBe(true);
    });

    it('returns true when the path carries a query string', () => {
        // Defensive — no caller passes a query today, but the cookie
        // contract must hold even if one ever does.
        expect(isSameOriginPath('/auth/session?refresh=true')).toBe(true);
    });

    it('returns true when the path carries a URL fragment', () => {
        expect(isSameOriginPath('/auth/session#hash')).toBe(true);
    });

    it('returns false for paths that share a prefix but are not subpaths', () => {
        // /auth/session-other is a sibling, not a subpath. Match must be
        // segment-aware, not naive startsWith.
        expect(isSameOriginPath('/auth/session-other')).toBe(false);
    });

    it('returns false for unrelated auth paths', () => {
        expect(isSameOriginPath('/auth/login')).toBe(false);
    });

    it('keeps the apps/web-only AT Protocol OAuth cluster same-origin', () => {
        // These exist ONLY on apps/web: the DPoP-bound OAuth session lives on
        // this origin and the callback URL is registered per-PDS. A call that
        // leaked to the cross-origin base would 404. Regression guard for the
        // whole cluster.
        expect(isSameOriginPath('/atproto/authorize-login')).toBe(true);
        expect(isSameOriginPath('/atproto/callback')).toBe(true);
        expect(isSameOriginPath('/atproto/client-metadata.json')).toBe(true);
    });

    it('no longer carves out /atproto/consume-token — the route is gone', () => {
        // The browser login sets its cookie in the callback now, so the token
        // swap was removed from apps/web. Its entry outlived it until 2026-11-14.
        expect(isSameOriginPath('/atproto/consume-token')).toBe(false);
    });

    it('no longer carves out /atproto/authorize — the connect ceremony is gone', () => {
        // `authorize` started the *connect* flow (an already-signed-in user
        // attaching a Bluesky identity). Bluesky is the login now, the route had
        // no caller, and it was removed along with the callback branch it fed.
        // Falling through to the cross-origin base is correct: there is nothing
        // on either origin to reach.
        expect(isSameOriginPath('/atproto/authorize')).toBe(false);
    });

    it('still sends /atproto/disconnect cross-origin — it is the one route in the cluster with no handshake', () => {
        expect(isSameOriginPath('/atproto/disconnect')).toBe(false);
    });

    it('returns false for non-auth paths that get cross-origin treatment', () => {
        expect(isSameOriginPath('/users/me')).toBe(false);
        expect(isSameOriginPath('/users/switch-org')).toBe(false);
        expect(isSameOriginPath('/replies')).toBe(false);
    });

    it('returns false for the empty string', () => {
        expect(isSameOriginPath('')).toBe(false);
    });

    // The atproto OAuth-flow endpoints (callback, client-metadata.json) stay
    // same-origin because the callback URL is PDS-registered to apps/web.
    // `disconnect` ported to core-api in PR-F3b stage 2 and is no longer in the
    // carve-out. (IVR / call-forwarding / phone-lookup paths were also
    // same-origin pre-PR-E4, but PR-E4 moved them to apps/telephony — callers
    // now use `telephonyApi` directly, not the same-origin carve-out.)
    it('returns true for the atproto OAuth-flow endpoints that stay on apps/web', () => {
        expect(isSameOriginPath('/atproto/authorize-login')).toBe(true);
        expect(isSameOriginPath('/atproto/callback')).toBe(true);
        expect(isSameOriginPath('/atproto/client-metadata.json')).toBe(true);
    });

    it('returns false for /atproto/disconnect after PR-F3b stage 2', () => {
        // The disconnect endpoint moved to core-api; client must dispatch
        // it cross-origin via `authenticatedApi`, not via the same-origin
        // carve-out.
        expect(isSameOriginPath('/atproto/disconnect')).toBe(false);
    });

    it('does not falsely match siblings of the carve-outs', () => {
        // Guards against naive startsWith — /atproto-foo is not in the
        // carve-out.
        expect(isSameOriginPath('/atproto-public')).toBe(false);
    });

    it('returns false for the retired IVR carve-out paths', () => {
        // Per PR-E4 — these now live on telephony's host, not apps/web.
        expect(isSameOriginPath('/users/me/call-forwarding')).toBe(false);
        expect(isSameOriginPath('/users/me/phone-lookup')).toBe(false);
    });
});

// ---------------------------------------------------------------------------
// Envelope-aware *Data methods
// ---------------------------------------------------------------------------

function mockFetch(response: { status?: number; body?: unknown }): ReturnType<typeof vi.fn> {
    const fn = vi.fn(async () => {
        const status = response.status ?? 200;
        return new Response(
            response.body === undefined ? null : JSON.stringify(response.body),
            { status, headers: { 'content-type': 'application/json' } },
        );
    });
    vi.stubGlobal('fetch', fn);
    return fn;
}

describe('api.getData', () => {
    beforeEach(() => {
        vi.resetAllMocks();
    });

    it('unwraps the envelope and returns .data', async () => {
        mockFetch({ body: { success: true, data: { id: 'u1', handle: 'alice' } } });

        const profile = await api.getData<{ id: string; handle: string }>('/users/alice');
        expect(profile).toEqual({ id: 'u1', handle: 'alice' });
    });

    it('throws ApiError when the endpoint returns an unwrapped body', async () => {
        // Simulates an endpoint not yet migrated to the standard envelope.
        // The point of the helper is to fail loudly here — silent
        // mismatches are how the original footgun hurt us.
        mockFetch({ body: { id: 'u1', handle: 'alice' } });

        await expect(api.getData('/users/alice')).rejects.toThrow(ApiError);
        await expect(api.getData('/users/alice')).rejects.toThrow(/missing 'success' field/);
    });

    it('throws ApiError when success: false (treats as error)', async () => {
        mockFetch({
            body: { success: false, error: { message: 'Not found' }, requestId: 'r' },
        });

        await expect(api.getData('/users/alice')).rejects.toMatchObject({
            name: 'ApiError',
            status: 500,
            message: 'Not found',
        });
    });

    it('propagates the underlying HTTP error (non-2xx) without unwrap', async () => {
        // A 4xx/5xx is caught by `request()` before envelope unwrap runs;
        // we get an ApiError whose status reflects the HTTP status, not
        // the envelope-shape 500. Message is read from `body.error.message`
        // (Phase 4 envelope).
        mockFetch({
            status: 404,
            body: { success: false, error: { message: 'Not found' }, requestId: 'r' },
        });

        await expect(api.getData('/users/alice')).rejects.toMatchObject({
            name: 'ApiError',
            status: 404,
            message: 'Not found',
        });
    });
});

describe('api.postData / patchData / deleteData', () => {
    beforeEach(() => {
        vi.resetAllMocks();
    });

    it('postData serializes body and unwraps', async () => {
        const fn = mockFetch({ body: { success: true, data: { id: 'p1' } } });

        const result = await api.postData<{ id: string }>('/prompts', { title: 'Hi' });
        expect(result).toEqual({ id: 'p1' });

        const [, init] = fn.mock.calls[0];
        expect((init as RequestInit).method).toBe('POST');
        expect((init as RequestInit).body).toBe(JSON.stringify({ title: 'Hi' }));
    });

    it('patchData serializes body and unwraps', async () => {
        const fn = mockFetch({ body: { success: true, data: { id: 'p1', title: 'Updated' } } });

        const result = await api.patchData<{ id: string; title: string }>('/prompts/p1', { title: 'Updated' });
        expect(result.title).toBe('Updated');

        const [, init] = fn.mock.calls[0];
        expect((init as RequestInit).method).toBe('PATCH');
    });

    it('carries the envelope requestId on the ApiError, so a generic failure can show it', async () => {
        mockFetch({
            status: 400,
            body: {
                success: false,
                error: { message: 'Failed to send SMS verification code', code: 'SMS_SEND_FAILED' },
                requestId: '485d8795-1035-42f3-9b47-8d04929b91f4',
            },
        });

        await expect(api.postData('/auth/otp/send', { phoneNumber: '+15551234567' })).rejects.toMatchObject({
            name: 'ApiError',
            status: 400,
            code: 'SMS_SEND_FAILED',
            requestId: '485d8795-1035-42f3-9b47-8d04929b91f4',
        });
    });

    it('falls back to the X-Request-ID header when the error body is not an envelope', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => new Response('upstream exploded', { status: 502, headers: { 'x-request-id': 'hdr-123' } })),
        );

        await expect(api.postData('/auth/otp/send', {})).rejects.toMatchObject({ status: 502, requestId: 'hdr-123' });
    });

    it('deleteData unwraps the envelope (e.g. for body-carrying deletes)', async () => {
        mockFetch({ body: { success: true, data: { deleted: 1 } } });
        const result = await api.deleteData<{ deleted: number }>('/prompts/p1');
        expect(result.deleted).toBe(1);
    });
});

describe('telephonyApi *Data variants', () => {
    beforeEach(() => {
        vi.resetAllMocks();
    });

    it('getData unwraps the envelope', async () => {
        mockFetch({ body: { success: true, data: { phoneNumber: '+1555' } } });

        const result = await telephonyApi.getData<{ phoneNumber: string }>('/users/me/call-forwarding');
        expect(result.phoneNumber).toBe('+1555');
    });

    it('postData serializes + unwraps', async () => {
        const fn = mockFetch({ body: { success: true, data: { ok: true } } });

        await telephonyApi.postData('/users/me/call-forwarding/verify', { code: '123' });

        const [, init] = fn.mock.calls[0];
        expect((init as RequestInit).method).toBe('POST');
        expect((init as RequestInit).body).toBe(JSON.stringify({ code: '123' }));
    });

    it('deleteData unwraps', async () => {
        mockFetch({ body: { success: true, data: { removed: true } } });
        const result = await telephonyApi.deleteData<{ removed: boolean }>('/users/me/call-forwarding');
        expect(result.removed).toBe(true);
    });
});

// CRM notes/tags used to go through a `relationshipsApi` client pointed at
// `apps/relationships`' own origin. That service folded into the BFF, so these
// are ordinary `api` calls now — which means they pick up the `/api/v1` prefix
// instead of being root-mounted. That prefix is the whole point of the move, so
// pin it.
describe('CRM notes via the default BFF client', () => {
    beforeEach(() => {
        vi.resetAllMocks();
    });

    it('getData unwraps the envelope and targets /api/v1/people', async () => {
        const fn = mockFetch({ body: { success: true, data: { notes: 'hi', tags: ['vip'] } } });

        const result = await api.getData<{ notes: string; tags: string[] }>('/people/u-bob/notes');
        expect(result.notes).toBe('hi');
        expect(result.tags).toEqual(['vip']);

        const [url] = fn.mock.calls[0];
        expect(url).toBe('/api/v1/people/u-bob/notes');
    });

    it('postData serializes + unwraps', async () => {
        const fn = mockFetch({ body: { success: true, data: null } });

        await api.postData('/people/u-bob/notes', { notes: 'updated' });

        const [url, init] = fn.mock.calls[0];
        expect(url).toBe('/api/v1/people/u-bob/notes');
        expect((init as RequestInit).method).toBe('POST');
        expect((init as RequestInit).body).toBe(JSON.stringify({ notes: 'updated' }));
    });
});

// ---------------------------------------------------------------------------
// Binary bodies — api.getBlob / authenticatedApi.getBlob
// ---------------------------------------------------------------------------

describe('api.getBlob', () => {
    it('returns the body as a Blob typed by the response Content-Type', async () => {
        const bytes = new Uint8Array([82, 73, 70, 70, 1, 2, 3]);
        const fn = vi.fn(async () => new Response(bytes, { status: 200, headers: { 'content-type': 'audio/webm' } }));
        vi.stubGlobal('fetch', fn);

        const blob = await api.getBlob('/prompts/p1/audio');

        expect(blob.type).toBe('audio/webm');
        expect(new Uint8Array(await blob.arrayBuffer())).toEqual(bytes);
        const [url, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
        expect(url).toMatch(/\/api\/v1\/prompts\/p1\/audio$/);
        expect(init.method).toBe('GET');
    });

    it('throws ApiError with the envelope message and code on a non-2xx', async () => {
        mockFetch({
            status: 404,
            body: { success: false, error: { message: 'This prompt has no audio to load', code: 'NO_AUDIO' }, requestId: 'r' },
        });

        await expect(api.getBlob('/prompts/p1/audio')).rejects.toMatchObject({
            name: 'ApiError',
            status: 404,
            code: 'NO_AUDIO',
            message: 'This prompt has no audio to load',
        });
    });
});

describe('authenticatedApi.getBlob', () => {
    it('attaches the bearer from the token provider, and retries a 401 once with a fresh token', async () => {
        const { createAuthenticatedApi } = await import('./authenticated-client');
        const seen: (string | null)[] = [];
        vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
            const auth = new Headers(init?.headers).get('authorization');
            seen.push(auth);
            return auth === 'Bearer fresh'
                ? new Response(new Uint8Array([1, 2]), { status: 200, headers: { 'content-type': 'audio/mp4' } })
                : new Response(JSON.stringify({ success: false, error: { message: 'expired' }, requestId: 'r' }), {
                      status: 401,
                      headers: { 'content-type': 'application/json' },
                  });
        }));

        const authed = createAuthenticatedApi({
            getToken: async (forceRefresh) => (forceRefresh ? 'fresh' : 'stale'),
        });
        const blob = await authed.getBlob('/prompts/p1/audio');

        expect(blob.type).toBe('audio/mp4');
        expect(seen).toEqual(['Bearer stale', 'Bearer fresh']);
    });
});
