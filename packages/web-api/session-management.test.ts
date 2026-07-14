import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

/**
 * Tests for `ensureSessionCookie` (apps/web's session cookie minting
 * orchestrator).
 *
 * PR-F3b stage 4: the actual `createSessionCookie` work moved to
 * core-api's `/api/v1/system/auth/mint-session-cookie` endpoint. The
 * code under test is the HTTP shim that calls it, plus the existing-
 * cookie verification path (now using `sessionVerifier` from stage 3).
 */

vi.mock('server-only', () => ({}));

// Stub next/headers so cookies() resolves predictably; per-test override
// available via `cookieStore` mutation.
const cookieStore = new Map<string, string>();
vi.mock('next/headers', () => ({
    cookies: async () => ({
        get: (name: string) => {
            const value = cookieStore.get(name);
            return value !== undefined ? { value } : undefined;
        },
    }),
}));

const verifySessionCookieMock = vi.fn();
vi.mock('./session-verifier', () => ({
    sessionVerifier: {
        verifySessionCookie: (cookie: string) => verifySessionCookieMock(cookie),
    },
}));

vi.mock('./logger', () => ({
    default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

const originalFetch = global.fetch;
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
    cookieStore.clear();
    // Stream 4 F7 G1: mint moved to the BFF. VOXPOP_API_BASE_URL is preferred;
    // CORE_API_BASE_URL is the deploy-ordering fallback. Set both to distinct
    // hosts so tests can assert which one wins.
    process.env.VOXPOP_API_BASE_URL = 'http://bff.test';
    process.env.CORE_API_BASE_URL = 'http://core-api.test';
    process.env.SYSTEM_AUTH_TOKEN = 'test-system-token';
    fetchMock = vi.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
});
afterEach(() => {
    global.fetch = originalFetch;
    delete process.env.VOXPOP_API_BASE_URL;
    vi.resetAllMocks();
});

const { ensureSessionCookie } = await import('./session-management');

function reqWith(bearer: string | null): NextRequest {
    const headers: HeadersInit = bearer
        ? { Authorization: `Bearer ${bearer}` }
        : {};
    return new NextRequest('https://voxpop.example.com/api/v1/auth/session', {
        method: 'POST',
        headers,
    });
}

describe('ensureSessionCookie', () => {
    it('401s when no Authorization header is present', async () => {
        const res = await ensureSessionCookie(reqWith(null));
        expect(res.status).toBe(401);
        // No fetch should have been attempted.
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('mints + sets the cookie via the BFF endpoint on success', async () => {
        fetchMock.mockResolvedValueOnce(
            new Response(
                JSON.stringify({ success: true, data: { sessionCookie: 'minted-cookie' } }),
                { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
        );

        const res = await ensureSessionCookie(reqWith('user-id-token'));

        expect(res.status).toBe(200);
        expect(fetchMock).toHaveBeenCalledTimes(1);

        const [url, init] = fetchMock.mock.calls[0];
        // VOXPOP_API_BASE_URL is preferred over the CORE_API_BASE_URL fallback.
        expect(url).toBe('http://bff.test/api/v1/system/auth/mint-session-cookie');
        expect((init as RequestInit).method).toBe('POST');
        const headers = new Headers((init as RequestInit).headers);
        expect(headers.get('Authorization')).toBe('Bearer test-system-token');
        const body = JSON.parse((init as RequestInit).body as string);
        expect(body.idToken).toBe('user-id-token');
        expect(typeof body.expiresInMs).toBe('number');
        expect(body.expiresInMs).toBe(5 * 24 * 60 * 60 * 1000);

        const setCookie = res.cookies.get('__session');
        expect(setCookie?.value).toBe('minted-cookie');
        expect(setCookie?.httpOnly).toBe(true);
        expect(setCookie?.sameSite).toBe('lax');
        // Request URL is HTTPS — Secure flag should be set.
        expect(setCookie?.secure).toBe(true);
    });

    it('falls back to CORE_API_BASE_URL when VOXPOP_API_BASE_URL is unset', async () => {
        delete process.env.VOXPOP_API_BASE_URL;
        fetchMock.mockResolvedValueOnce(
            new Response(
                JSON.stringify({ success: true, data: { sessionCookie: 'minted-cookie' } }),
                { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
        );

        const res = await ensureSessionCookie(reqWith('user-id-token'));

        expect(res.status).toBe(200);
        const [url] = fetchMock.mock.calls[0];
        expect(url).toBe('http://core-api.test/api/v1/system/auth/mint-session-cookie');
    });

    it('returns 401 when the mint endpoint rejects the ID token (INVALID_ID_TOKEN envelope)', async () => {
        fetchMock.mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    success: false,
                    error: { message: 'Invalid ID token', code: 'INVALID_ID_TOKEN' },
                    requestId: 'rq-1',
                }),
                { status: 400, headers: { 'Content-Type': 'application/json' } },
            ),
        );

        const res = await ensureSessionCookie(reqWith('expired-token'));

        expect(res.status).toBe(401);
        // Standard error envelope: `{ success: false, error: { message } }`.
        const body = await res.json();
        expect(body.success).toBe(false);
        expect(body.error.message).toBeTruthy();
    });

    it('returns 500 when the mint endpoint is unreachable', async () => {
        fetchMock.mockRejectedValueOnce(new Error('fetch failed'));

        const res = await ensureSessionCookie(reqWith('user-id-token'));

        expect(res.status).toBe(500);
    });

    it('returns 500 when both base URLs are missing', async () => {
        delete process.env.VOXPOP_API_BASE_URL;
        delete process.env.CORE_API_BASE_URL;

        const res = await ensureSessionCookie(reqWith('user-id-token'));

        expect(res.status).toBe(500);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('verifies an existing valid session cookie and proceeds with mint', async () => {
        cookieStore.set('__session', 'existing-valid-cookie');
        verifySessionCookieMock.mockResolvedValueOnce({ uid: 'user-1' });
        fetchMock.mockResolvedValueOnce(
            new Response(JSON.stringify({ success: true, data: { sessionCookie: 'fresh' } }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            }),
        );

        const res = await ensureSessionCookie(reqWith('id-token'));

        expect(res.status).toBe(200);
        expect(verifySessionCookieMock).toHaveBeenCalledWith('existing-valid-cookie');
    });

    it('clears an invalid existing cookie when mint also fails (no bearer present)', async () => {
        cookieStore.set('__session', 'expired-cookie');
        verifySessionCookieMock.mockRejectedValueOnce(new Error('expired'));

        const res = await ensureSessionCookie(reqWith(null));

        expect(res.status).toBe(401);
        // The Set-Cookie clear path is signalled via NextResponse.cookies.delete;
        // confirm a delete was scheduled by checking the response headers
        // include a clearing Set-Cookie.
        const setCookieHeader = res.headers.get('set-cookie') || '';
        expect(setCookieHeader.toLowerCase()).toContain('__session=');
        expect(setCookieHeader.toLowerCase()).toMatch(/max-age=0|expires=/);
    });
});
