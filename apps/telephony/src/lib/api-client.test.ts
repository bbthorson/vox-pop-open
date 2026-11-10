import { describe, it, expect, vi, beforeEach } from 'vitest';
import { apiRequest, ApiClientError, withQuery } from './api-client.js';

/**
 * Tests for the telephony → Vox Pop BFF HTTP client.
 *
 * Mocks global `fetch` to assert request shape (URL, method, headers,
 * body) and verifies response handling for happy path, non-2xx, 204,
 * envelope-passthrough, and the two auth modes.
 */

const BASE = 'https://vox-pop-api.test.example';
const SYSTEM_TOKEN = 'test-system-token-xyz-abcdef-1234'; // 32 chars

beforeEach(() => {
    vi.stubEnv('VOXPOP_API_BASE_URL', BASE);
    vi.stubEnv('SYSTEM_AUTH_TOKEN', SYSTEM_TOKEN);
});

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

describe('apiRequest', () => {
    it('attaches system bearer for system-auth requests', async () => {
        const fn = mockFetch({ body: { success: true, data: { uid: 'u1' } } });

        const result = await apiRequest<{ data: { uid: string } }>(
            '/api/v1/call-forwarding/by-phone?phoneNumber=%2B15551234567',
            { auth: { mode: 'system' } },
        );

        expect(result.data.uid).toBe('u1');
        const [url, init] = fn.mock.calls[0];
        expect(url).toBe(`${BASE}/api/v1/call-forwarding/by-phone?phoneNumber=%2B15551234567`);
        expect((init as RequestInit).method).toBe('GET');
        expect((init as RequestInit).headers).toMatchObject({
            authorization: `Bearer ${SYSTEM_TOKEN}`,
        });
    });

    it('forwards the user bearer for user-auth requests', async () => {
        const fn = mockFetch({ body: { success: true } });

        await apiRequest('/api/v1/users/me/call-forwarding', {
            auth: { mode: 'user', bearer: 'user-session-jwt' },
        });

        const [, init] = fn.mock.calls[0];
        expect((init as RequestInit).headers).toMatchObject({
            authorization: 'Bearer user-session-jwt',
        });
    });

    it('does not double-wrap a Bearer-prefixed user token', async () => {
        const fn = mockFetch({ body: { success: true } });

        await apiRequest('/api/v1/users/me/call-forwarding', {
            auth: { mode: 'user', bearer: 'Bearer already-prefixed-token' },
        });

        const [, init] = fn.mock.calls[0];
        expect((init as RequestInit).headers).toMatchObject({
            authorization: 'Bearer already-prefixed-token',
        });
    });

    it('serializes a JSON body and sets content-type', async () => {
        const fn = mockFetch({ body: { success: true } });

        await apiRequest('/api/v1/system/replies', {
            method: 'POST',
            auth: { mode: 'system' },
            body: { authorUid: 'u1', promptId: 'p1', audioUrl: 'https://example.com/a.webm' },
        });

        const [, init] = fn.mock.calls[0];
        expect((init as RequestInit).method).toBe('POST');
        expect((init as RequestInit).body).toBe(
            JSON.stringify({ authorUid: 'u1', promptId: 'p1', audioUrl: 'https://example.com/a.webm' }),
        );
        expect((init as RequestInit).headers).toMatchObject({
            'content-type': 'application/json',
        });
    });

    it('throws ApiClientError with status + body preview on non-2xx', async () => {
        mockFetch({
            status: 404,
            body: { success: false, error: { message: 'not found' }, requestId: 'r' },
        });

        await expect(
            apiRequest('/api/v1/call-forwarding/by-phone?phoneNumber=x', {
                auth: { mode: 'system' },
            }),
        ).rejects.toMatchObject({
            name: 'ApiClientError',
            status: 404,
        });
    });

    it('returns null on 204 No Content', async () => {
        mockFetch({ status: 204 });

        const result = await apiRequest('/api/v1/users/me/call-forwarding', {
            method: 'DELETE',
            auth: { mode: 'user', bearer: 't' },
        });

        expect(result).toBeNull();
    });

    it('throws when VOXPOP_API_BASE_URL is unset', async () => {
        vi.stubEnv('VOXPOP_API_BASE_URL', undefined);

        await expect(
            apiRequest('/api/v1/anything', { auth: { mode: 'system' } }),
        ).rejects.toThrow(/VOXPOP_API_BASE_URL is not set/);
    });

    it('throws when no system-auth secret is set', async () => {
        vi.stubEnv('SYSTEM_AUTH_TOKEN', undefined);
        vi.stubEnv('SYSTEM_AUTH_TOKEN_TELEPHONY', undefined);

        await expect(
            apiRequest('/api/v1/anything', { auth: { mode: 'system' } }),
        ).rejects.toThrow(/SYSTEM_AUTH_TOKEN_TELEPHONY .* is not set/);
    });

    it('prefers telephony\'s own secret over the legacy shared one', async () => {
        // The caller split: the BFF identifies which deployable is calling by
        // which secret it presents, and refuses telephony on routes it has no
        // business reaching (session minting, tier grants, OAuth state). That
        // only works if this Worker actually sends its own secret once it has
        // one — the fallback below is for the window before it does.
        vi.stubEnv('SYSTEM_AUTH_TOKEN', 'legacy-shared-secret-abcdefghijklm');
        vi.stubEnv('SYSTEM_AUTH_TOKEN_TELEPHONY', 'telephony-only-secret-abcdefghijkl');
        const fn = mockFetch({ body: { ok: true } });

        await apiRequest('/api/v1/anything', { auth: { mode: 'system' } });

        expect(fn.mock.calls[0][1].headers.authorization).toBe(
            'Bearer telephony-only-secret-abcdefghijkl',
        );
        vi.stubEnv('SYSTEM_AUTH_TOKEN_TELEPHONY', undefined);
    });

    it('normalizes trailing slash on base + leading slash on path', async () => {
        vi.stubEnv('VOXPOP_API_BASE_URL', `${BASE}/`);
        const fn = mockFetch({ body: { ok: true } });

        await apiRequest('/api/v1/health', { auth: { mode: 'none' } });

        const [url] = fn.mock.calls[0];
        expect(url).toBe(`${BASE}/api/v1/health`);
    });

    it('routes every request at the BFF — there is no second upstream to select', async () => {
        const fn = mockFetch({ body: { success: true } });

        await apiRequest('/api/v1/system/replies', {
            method: 'POST',
            auth: { mode: 'system' },
            body: {},
        });

        const [url] = fn.mock.calls[0];
        expect(url).toBe(`${BASE}/api/v1/system/replies`);
    });

    // F7 C removed the `CORE_API_BASE_URL` fallback along with the `core`
    // ServiceTarget. With one upstream left there is nothing to degrade TO, so an
    // unset base must fail loudly at request time rather than silently addressing
    // a decommissioned backend.
    it('throws when VOXPOP_API_BASE_URL is unset rather than falling back to a retired upstream', async () => {
        vi.stubEnv('VOXPOP_API_BASE_URL', undefined);
        const fn = mockFetch({ body: { success: true } });

        await expect(
            apiRequest('/api/v1/connectors/telephony/config', { auth: { mode: 'system' } }),
        ).rejects.toThrow(/VOXPOP_API_BASE_URL is not set/);

        expect(fn).not.toHaveBeenCalled();
    });

    it('sends Idempotency-Key when supplied — a retried Twilio webhook must not duplicate a voicemail', async () => {
        const fn = mockFetch({ body: { success: true } });

        await apiRequest('/api/v1/system/replies', {
            method: 'POST',
            auth: { mode: 'system' },
            body: {},
            idempotencyKey: 'RE123',
        });

        const [, init] = fn.mock.calls[0] as [string, RequestInit];
        expect((init.headers as Record<string, string>)['idempotency-key']).toBe('RE123');
    });

    it('lets fetch set Content-Type for a multipart body, so the boundary survives', async () => {
        const fn = mockFetch({ body: { success: true } });

        const formData = new FormData();
        formData.append('file', new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/mpeg' }), 'v.mp3');

        await apiRequest('/api/v1/system/audio/upload', {
            method: 'POST',
            auth: { mode: 'system' },
            formData,
        });

        const [, init] = fn.mock.calls[0] as [string, RequestInit];
        expect((init.headers as Record<string, string>)['content-type']).toBeUndefined();
        expect(init.body).toBeInstanceOf(FormData);
    });

    // Lookups carry the caller's number in the query, and the thrown error's
    // message is what the error handler logs.
    it('keeps the query string out of the error it throws on non-2xx', async () => {
        mockFetch({ status: 500, body: {} });

        const err = await apiRequest('/api/v1/call-forwarding/by-phone?phoneNumber=%2B15551234567', {
            auth: { mode: 'system' },
        }).catch((e: unknown) => e);

        expect(err).toBeInstanceOf(ApiClientError);
        if (!(err instanceof ApiClientError)) return;
        expect(err.path).toBe('/api/v1/call-forwarding/by-phone');
        expect(err.message).not.toContain('5551234567');
    });

    it('ApiClientError carries status, path, and message', () => {
        const err = new ApiClientError(503, '/x', 'down');
        expect(err.status).toBe(503);
        expect(err.path).toBe('/x');
        expect(err.message).toContain('503');
        expect(err.message).toContain('down');
    });
});

describe('withQuery', () => {
    it('appends params with ?', () => {
        expect(withQuery('/x', { a: 1, b: 'two' })).toBe('/x?a=1&b=two');
    });

    it('uses & when path already has a query', () => {
        expect(withQuery('/x?a=1', { b: 2 })).toBe('/x?a=1&b=2');
    });

    it('skips undefined / null / empty values', () => {
        expect(withQuery('/x', { a: 1, b: undefined, c: null, d: '' })).toBe('/x?a=1');
    });

    it('returns path unchanged when no params', () => {
        expect(withQuery('/x', { a: undefined })).toBe('/x');
    });
});
