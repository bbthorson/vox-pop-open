import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('react', () => ({
    // Per-argument memoization matches the real React `cache()` contract.
    // Unique handles across tests naturally miss the cache; a thrown call
    // doesn't populate the map, so retries re-execute. Multi-test suites
    // that share args should `vi.resetModules()` between tests.
    cache: <T extends (...args: unknown[]) => unknown>(fn: T): T => {
        const map = new Map<string, unknown>();
        return ((...args: unknown[]) => {
            const key = JSON.stringify(args);
            if (!map.has(key)) map.set(key, fn(...args));
            return map.get(key);
        }) as T;
    },
}));

const { mockHeaders } = vi.hoisted(() => ({ mockHeaders: vi.fn() }));
vi.mock('next/headers', () => ({ headers: mockHeaders }));

// Pin `APP_CONFIG.BASE_URL` to a known value so assertions on the fetched
// URL don't depend on the test-runner's environment.
vi.mock('@/config/app', () => ({
    APP_CONFIG: { BASE_URL: 'https://app.example.com' },
}));

import { httpImpl } from './server-proxy-http';

const cookieOnly = (value: string | null) => ({
    get: (name: string) => (name.toLowerCase() === 'cookie' ? value : null),
});

describe('httpImpl.feeds.getCachedHandleResolution', () => {
    const originalFetch = global.fetch;

    beforeEach(() => {
        mockHeaders.mockReset();
        mockHeaders.mockResolvedValue(cookieOnly('__session=session-token'));
    });

    afterEach(() => {
        global.fetch = originalFetch;
    });

    it('GETs the parity endpoint with cookie forwarded and returns body.data', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ success: true, data: { type: 'user', uid: 'u1' } }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        const result = await httpImpl.feeds!.getCachedHandleResolution!('alice');

        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://app.example.com/api/v1/resolve/alice');
        expect(init.headers).toEqual({ cookie: '__session=session-token' });
        expect(init.cache).toBe('no-store');
        expect(result).toEqual({ type: 'user', uid: 'u1' });
    });

    it('url-encodes the handle', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ success: true, data: null }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        await httpImpl.feeds!.getCachedHandleResolution!('name with spaces');

        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://app.example.com/api/v1/resolve/name%20with%20spaces');
    });

    it('ignores spoofed Host / X-Forwarded-Host headers on the incoming request', async () => {
        // Attacker-controlled headers must NOT influence the fetch destination.
        // Base URL comes from `APP_CONFIG.BASE_URL` (static config), not from
        // `headers()`.
        mockHeaders.mockResolvedValue({
            get: (name: string) => {
                const lower = name.toLowerCase();
                if (lower === 'host') return 'evil.com';
                if (lower === 'x-forwarded-host') return 'evil.com';
                if (lower === 'cookie') return '__session=victim-session';
                return null;
            },
        });
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ success: true, data: null }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        await httpImpl.feeds!.getCachedHandleResolution!('spoofy');

        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://app.example.com/api/v1/resolve/spoofy');
        expect(url).not.toContain('evil.com');
    });

    it('throws when the response is not ok', async () => {
        global.fetch = vi.fn().mockResolvedValue({
            ok: false,
            status: 503,
            json: async () => ({}),
        }) as unknown as typeof fetch;

        await expect(httpImpl.feeds!.getCachedHandleResolution!('bob')).rejects.toThrow(/HTTP 503/);
    });

    it('throws when body.success is false', async () => {
        global.fetch = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ success: false, error: 'bad input' }),
        }) as unknown as typeof fetch;

        await expect(httpImpl.feeds!.getCachedHandleResolution!('carol')).rejects.toThrow(/non-success body/);
    });

    it('throws when the envelope is malformed (Zod validation)', async () => {
        // e.g., endpoint accidentally returns a bare array or a wrong shape.
        global.fetch = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => [1, 2, 3],
        }) as unknown as typeof fetch;

        await expect(httpImpl.feeds!.getCachedHandleResolution!('weirdshape')).rejects.toThrow(/malformed envelope/);
    });

    it('omits cookie header when request has none', async () => {
        mockHeaders.mockResolvedValue(cookieOnly(null));
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ success: true, data: null }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        await httpImpl.feeds!.getCachedHandleResolution!('anon');

        const [, init] = fetchMock.mock.calls[0];
        expect(init.headers).toEqual({});
    });
});

describe('httpImpl.feeds.getCachedUserProfileData', () => {
    const originalFetch = global.fetch;

    beforeEach(() => {
        mockHeaders.mockReset();
        mockHeaders.mockResolvedValue(cookieOnly('__session=profile-session'));
    });

    afterEach(() => {
        global.fetch = originalFetch;
    });

    it('GETs /api/v1/users/{handle}/profile with cookie forwarded', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: { profile: { handle: 'dana' }, prompts: [] } }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        const result = await httpImpl.feeds!.getCachedUserProfileData!('dana');

        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://app.example.com/api/v1/users/dana/profile');
        expect(init.headers).toEqual({ cookie: '__session=profile-session' });
        expect(init.cache).toBe('no-store');
        expect(result).toEqual({ profile: { handle: 'dana' }, prompts: [] });
    });

    it('url-encodes the handle', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: {} }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        await httpImpl.feeds!.getCachedUserProfileData!('dr. who');

        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('https://app.example.com/api/v1/users/dr.%20who/profile');
    });

    it('returns null on 404 (endpoint signals not-found via status)', async () => {
        global.fetch = vi.fn().mockResolvedValue({
            ok: false,
            status: 404,
            json: async () => ({ success: false, error: 'User not found' }),
        }) as unknown as typeof fetch;

        const result = await httpImpl.feeds!.getCachedUserProfileData!('ghost');

        expect(result).toBeNull();
    });

    it('throws when the response is a non-404 error (e.g. 500)', async () => {
        global.fetch = vi.fn().mockResolvedValue({
            ok: false,
            status: 500,
            json: async () => ({}),
        }) as unknown as typeof fetch;

        await expect(httpImpl.feeds!.getCachedUserProfileData!('errona')).rejects.toThrow(/HTTP 500/);
    });

    it('throws when body.success is false on a 200 (malformed endpoint response)', async () => {
        global.fetch = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ success: false, error: 'malformed' }),
        }) as unknown as typeof fetch;

        await expect(httpImpl.feeds!.getCachedUserProfileData!('malformed')).rejects.toThrow(/non-success body/);
    });

    it('omits cookie header when request has none', async () => {
        mockHeaders.mockResolvedValue(cookieOnly(null));
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: {} }),
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        await httpImpl.feeds!.getCachedUserProfileData!('anonprof');

        const [, init] = fetchMock.mock.calls[0];
        expect(init.headers).toEqual({});
    });
});
