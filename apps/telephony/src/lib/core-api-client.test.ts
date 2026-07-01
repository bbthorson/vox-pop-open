import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { coreApiRequest, CoreApiClientError, withQuery } from './core-api-client.js';

/**
 * Tests for the telephony → core-api HTTP client.
 *
 * Mocks global `fetch` to assert request shape (URL, method, headers,
 * body) and verifies response handling for happy path, non-2xx, 204,
 * envelope-passthrough, and the two auth modes.
 */

const originalFetch = globalThis.fetch;
const originalBase = process.env.CORE_API_BASE_URL;
const originalVoxpop = process.env.VOXPOP_API_BASE_URL;
const originalToken = process.env.SYSTEM_AUTH_TOKEN;

const BASE = 'https://core-api.test.example';
const VOXPOP_BASE = 'https://vox-pop-api.test.example';
const SYSTEM_TOKEN = 'test-system-token-xyz-abcdef-1234'; // 32 chars

beforeEach(() => {
    process.env.CORE_API_BASE_URL = BASE;
    process.env.VOXPOP_API_BASE_URL = VOXPOP_BASE;
    process.env.SYSTEM_AUTH_TOKEN = SYSTEM_TOKEN;
    process.env.LOG_LEVEL = 'silent';
});

afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalBase === undefined) {
        delete process.env.CORE_API_BASE_URL;
    } else {
        process.env.CORE_API_BASE_URL = originalBase;
    }
    if (originalVoxpop === undefined) {
        delete process.env.VOXPOP_API_BASE_URL;
    } else {
        process.env.VOXPOP_API_BASE_URL = originalVoxpop;
    }
    if (originalToken === undefined) {
        delete process.env.SYSTEM_AUTH_TOKEN;
    } else {
        process.env.SYSTEM_AUTH_TOKEN = originalToken;
    }
});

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

describe('coreApiRequest', () => {
    it('attaches system bearer for system-auth requests', async () => {
        const fn = mockFetch({ body: { success: true, data: { uid: 'u1' } } });

        const result = await coreApiRequest<{ data: { uid: string } }>(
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

        await coreApiRequest('/api/v1/users/me/call-forwarding', {
            auth: { mode: 'user', bearer: 'user-firebase-id-token' },
        });

        const [, init] = fn.mock.calls[0];
        expect((init as RequestInit).headers).toMatchObject({
            authorization: 'Bearer user-firebase-id-token',
        });
    });

    it('does not double-wrap a Bearer-prefixed user token', async () => {
        const fn = mockFetch({ body: { success: true } });

        await coreApiRequest('/api/v1/users/me/call-forwarding', {
            auth: { mode: 'user', bearer: 'Bearer already-prefixed-token' },
        });

        const [, init] = fn.mock.calls[0];
        expect((init as RequestInit).headers).toMatchObject({
            authorization: 'Bearer already-prefixed-token',
        });
    });

    it('serializes a JSON body and sets content-type', async () => {
        const fn = mockFetch({ body: { success: true } });

        await coreApiRequest('/api/v1/system/replies', {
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

    it('throws CoreApiClientError with status + body preview on non-2xx', async () => {
        mockFetch({
            status: 404,
            body: { success: false, error: { message: 'not found' }, requestId: 'r' },
        });

        await expect(
            coreApiRequest('/api/v1/call-forwarding/by-phone?phoneNumber=x', {
                auth: { mode: 'system' },
            }),
        ).rejects.toMatchObject({
            name: 'CoreApiClientError',
            status: 404,
        });
    });

    it('returns null on 204 No Content', async () => {
        mockFetch({ status: 204 });

        const result = await coreApiRequest('/api/v1/users/me/call-forwarding', {
            method: 'DELETE',
            auth: { mode: 'user', bearer: 't' },
        });

        expect(result).toBeNull();
    });

    it('throws when CORE_API_BASE_URL is unset', async () => {
        delete process.env.CORE_API_BASE_URL;

        await expect(
            coreApiRequest('/api/v1/anything', { auth: { mode: 'system' } }),
        ).rejects.toThrow(/CORE_API_BASE_URL is not set/);
    });

    it('throws when SYSTEM_AUTH_TOKEN is unset for system-auth', async () => {
        delete process.env.SYSTEM_AUTH_TOKEN;

        await expect(
            coreApiRequest('/api/v1/anything', { auth: { mode: 'system' } }),
        ).rejects.toThrow(/SYSTEM_AUTH_TOKEN is not set/);
    });

    it('normalizes trailing slash on base + leading slash on path', async () => {
        process.env.CORE_API_BASE_URL = `${BASE}/`;
        const fn = mockFetch({ body: { ok: true } });

        await coreApiRequest('/api/v1/health', { auth: { mode: 'none' } });

        const [url] = fn.mock.calls[0];
        expect(url).toBe(`${BASE}/api/v1/health`);
    });

    it("targets VOXPOP_API_BASE_URL when service is 'voxpop'", async () => {
        const fn = mockFetch({ body: { success: true, data: { uid: 'u1' } } });

        await coreApiRequest('/api/v1/call-forwarding/by-phone?phoneNumber=x', {
            auth: { mode: 'system' },
            service: 'voxpop',
        });

        const [url] = fn.mock.calls[0];
        expect(url).toBe(`${VOXPOP_BASE}/api/v1/call-forwarding/by-phone?phoneNumber=x`);
    });

    it("defaults to CORE_API_BASE_URL when service is omitted or 'core'", async () => {
        const fn = mockFetch({ body: { success: true } });

        await coreApiRequest('/api/v1/system/replies', {
            method: 'POST',
            auth: { mode: 'system' },
            body: {},
        });

        const [url] = fn.mock.calls[0];
        expect(url).toBe(`${BASE}/api/v1/system/replies`);
    });

    it("falls back to CORE_API_BASE_URL for a 'voxpop' request when VOXPOP_API_BASE_URL is unset", async () => {
        delete process.env.VOXPOP_API_BASE_URL;
        const fn = mockFetch({ body: { success: true } });

        await coreApiRequest('/api/v1/connectors/telephony/config', {
            auth: { mode: 'system' },
            service: 'voxpop',
        });

        const [url] = fn.mock.calls[0];
        expect(url).toBe(`${BASE}/api/v1/connectors/telephony/config`);
    });

    it('CoreApiClientError carries status, path, and message', () => {
        const err = new CoreApiClientError(503, '/x', 'down');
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
