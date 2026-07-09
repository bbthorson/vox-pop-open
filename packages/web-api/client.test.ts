import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { resolveBase, resolveRelationshipsBase, resolveVoxPopBase, isVoxPopBffConfigured, isSameOriginPath, api, telephonyApi, relationshipsApi, ApiError } from './client';

describe('resolveBase', () => {
    it('returns the relative /api/v1 path when NEXT_PUBLIC_CORE_API_BASE_URL is undefined', () => {
        expect(resolveBase(undefined)).toBe('/api/v1');
    });

    it('treats an empty-string env var as unset (relative path)', () => {
        expect(resolveBase('')).toBe('/api/v1');
    });

    it('prepends a configured core-api origin to /api/v1', () => {
        expect(resolveBase('https://core.example.com')).toBe(
            'https://core.example.com/api/v1',
        );
    });

    it('does not strip a trailing path from the env var (caller-error documentation)', () => {
        // Documents current behavior: callers should set the bare host,
        // not include /api/v1 themselves. If this assertion ever fails, it
        // means resolveBase grew normalization logic — update the apphosting
        // comment block in lockstep.
        expect(resolveBase('https://core.example.com/api/v1')).toBe(
            'https://core.example.com/api/v1/api/v1',
        );
    });
});

describe('resolveRelationshipsBase', () => {
    it('returns empty string (same-origin) when the env var is undefined', () => {
        expect(resolveRelationshipsBase(undefined)).toBe('');
    });

    it('treats an empty-string env var as unset (same-origin)', () => {
        expect(resolveRelationshipsBase('')).toBe('');
    });

    it('returns the configured origin verbatim (root-mounted, no /api/v1)', () => {
        expect(resolveRelationshipsBase('https://relationships.example.com')).toBe(
            'https://relationships.example.com',
        );
    });

    it('strips a single trailing slash so paths concatenate cleanly', () => {
        expect(resolveRelationshipsBase('https://relationships.example.com/')).toBe(
            'https://relationships.example.com',
        );
    });
});

describe('resolveVoxPopBase', () => {
    it('returns the relative /api/v1 path when NEXT_PUBLIC_VOXPOP_API_BASE_URL is undefined', () => {
        // Same-origin fallback; callers gate on isVoxPopBffConfigured() so this
        // is only reached under misconfiguration.
        expect(resolveVoxPopBase(undefined)).toBe('/api/v1');
    });

    it('treats an empty-string env var as unset (relative path)', () => {
        expect(resolveVoxPopBase('')).toBe('/api/v1');
    });

    it('prepends a configured BFF origin to /api/v1 (mirrors core-api, not root-mounted)', () => {
        expect(resolveVoxPopBase('https://vox-pop-api.example.com')).toBe(
            'https://vox-pop-api.example.com/api/v1',
        );
    });
});

describe('isVoxPopBffConfigured', () => {
    it('is false when the env var is undefined', () => {
        expect(isVoxPopBffConfigured(undefined)).toBe(false);
    });

    it('is false for an empty-string env var', () => {
        expect(isVoxPopBffConfigured('')).toBe(false);
    });

    it('is true when a BFF base URL is set', () => {
        expect(isVoxPopBffConfigured('https://vox-pop-api.example.com')).toBe(true);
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

    it('keeps the apps/web-only AT Protocol cluster same-origin', () => {
        // These routes exist ONLY on apps/web (DPoP OAuth session lives here);
        // core-api has no equivalent. publish-prompt 404'd in prod before it
        // was added here (it's called via the cross-origin-capable
        // authenticatedApi). Regression guard for that whole cluster.
        expect(isSameOriginPath('/atproto/authorize')).toBe(true);
        expect(isSameOriginPath('/atproto/authorize-login')).toBe(true);
        expect(isSameOriginPath('/atproto/callback')).toBe(true);
        expect(isSameOriginPath('/atproto/client-metadata.json')).toBe(true);
        expect(isSameOriginPath('/atproto/consume-token')).toBe(true);
        expect(isSameOriginPath('/atproto/publish-prompt')).toBe(true);
    });

    it('still sends /atproto/disconnect cross-origin (moved to core-api)', () => {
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

    // The atproto OAuth-flow endpoints (authorize, callback,
    // client-metadata.json) stay same-origin because the callback URL is
    // PDS-registered to apps/web. `disconnect` ported to core-api in
    // PR-F3b stage 2 and is no longer in the carve-out. (IVR /
    // call-forwarding / phone-lookup paths were also same-origin
    // pre-PR-E4, but PR-E4 moved them to apps/telephony — callers now
    // use `telephonyApi` directly, not the same-origin carve-out.)
    it('returns true for the atproto OAuth-flow endpoints that stay on apps/web', () => {
        expect(isSameOriginPath('/atproto/authorize')).toBe(true);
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

const originalFetch = globalThis.fetch;

function mockFetch(response: { status?: number; body?: unknown }): ReturnType<typeof vi.fn> {
    const fn = vi.fn(async () => {
        const status = response.status ?? 200;
        return new Response(
            response.body === undefined ? null : JSON.stringify(response.body),
            { status, headers: { 'content-type': 'application/json' } },
        );
    });
    globalThis.fetch = fn as unknown as typeof fetch;
    return fn;
}

afterEach(() => {
    globalThis.fetch = originalFetch;
});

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

describe('relationshipsApi *Data variants', () => {
    beforeEach(() => {
        vi.resetAllMocks();
    });

    it('getData unwraps the envelope', async () => {
        mockFetch({ body: { success: true, data: { notes: 'hi', tags: ['vip'] } } });

        const result = await relationshipsApi.getData<{ notes: string; tags: string[] }>('/people/u-bob/notes');
        expect(result.notes).toBe('hi');
        expect(result.tags).toEqual(['vip']);
    });

    it('postData serializes + unwraps', async () => {
        const fn = mockFetch({ body: { success: true, data: null } });

        await relationshipsApi.postData('/people/u-bob/notes', { notes: 'updated' });

        const [, init] = fn.mock.calls[0];
        expect((init as RequestInit).method).toBe('POST');
        expect((init as RequestInit).body).toBe(JSON.stringify({ notes: 'updated' }));
    });
});
