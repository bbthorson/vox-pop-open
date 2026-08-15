import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextResponse } from 'next/server';
import { createTestRequest, MOCK_RATE_LIMITS } from '@/test/api-helpers';

/**
 * Tests for `POST /api/v1/atproto/exchange-code` — the mobile counterpart of
 * `consume-token`, redeeming a one-time handoff code for a Firebase custom
 * token.
 *
 * This route is unauthenticated by necessity (the caller has no session yet),
 * so the tests lean on the two things that stand in for auth: the rate limit,
 * and the fact that every BFF rejection collapses to one indistinguishable 400.
 */

vi.mock('server-only', () => ({}));
vi.mock('@vox-pop/bff-client/logger', () => ({
    default: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
    correlationId: () => 'test-req-id',
}));
vi.mock('@vox-pop/bff-client/rate-limit', () => ({
    rateLimit: vi.fn(),
    RATE_LIMITS: MOCK_RATE_LIMITS,
}));

import { rateLimit, RATE_LIMITS } from '@vox-pop/bff-client/rate-limit';
import { POST } from './route';

const CODE = 'kZ8mQ2vX9pL4nR7tW1yB3cD5fG6hJ0aS8dF2gH4jK6l';
const VERIFIER = 'aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5bC7dE9f';

/**
 * What the BFF's handoff store hands back on a successful consume: the session
 * JWT pair plus the uid. All four token fields are required — an access token
 * with no refresh token would give the device fifteen minutes and no way to
 * renew, which presents as the app logging itself out just after a successful
 * login.
 */
const CONSUMED = {
    uid: 'u1',
    accessToken: 'jwt-access-abc',
    accessExpiresAt: '2026-08-12T00:15:00.000Z',
    refreshToken: 'vpr_refresh-abc',
    refreshExpiresAt: '2026-09-11T00:00:00.000Z',
};

const originalFetch = global.fetch;
let fetchMock: ReturnType<typeof vi.fn>;

function request(body: unknown) {
    return createTestRequest('/api/v1/atproto/exchange-code', { method: 'POST', body });
}

describe('POST /api/v1/atproto/exchange-code', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(rateLimit).mockResolvedValue(null);
        process.env.VOXPOP_API_BASE_URL = 'http://bff.test';
        process.env.SYSTEM_AUTH_TOKEN = 'test-system-token';
        fetchMock = vi.fn();
        global.fetch = fetchMock as unknown as typeof fetch;
    });

    afterEach(() => {
        global.fetch = originalFetch;
        delete process.env.VOXPOP_API_BASE_URL;
        delete process.env.SYSTEM_AUTH_TOKEN;
    });

    it('applies RATE_LIMITS.auth', async () => {
        fetchMock.mockResolvedValueOnce(
            new Response(JSON.stringify({ success: true, data: CONSUMED }), { status: 200 }),
        );
        const req = request({ code: CODE, verifier: VERIFIER });
        await POST(req);
        expect(rateLimit).toHaveBeenCalledWith(req, RATE_LIMITS.auth);
    });

    it('returns the rate-limit response without calling the BFF', async () => {
        vi.mocked(rateLimit).mockResolvedValue(
            NextResponse.json({ error: 'Too many requests' }, { status: 429 }),
        );

        const res = await POST(request({ code: CODE, verifier: VERIFIER }));

        expect(res.status).toBe(429);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('forwards the code and verifier to the BFF and returns the session pair', async () => {
        fetchMock.mockResolvedValueOnce(
            new Response(JSON.stringify({ success: true, data: CONSUMED }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            }),
        );

        const res = await POST(request({ code: CODE, verifier: VERIFIER }));

        expect(res.status).toBe(200);
        // The JWT pair is the whole credential set since collapse phase 3c —
        // no `sessionToken`. `uid` rides along because the app keys local state
        // on it before any authenticated read returns one.
        expect(await res.json()).toMatchObject({
            data: {
                user: { uid: 'u1' },
                accessToken: 'jwt-access-abc',
                accessExpiresAt: CONSUMED.accessExpiresAt,
                refreshToken: 'vpr_refresh-abc',
                refreshExpiresAt: CONSUMED.refreshExpiresAt,
            },
        });

        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe(
            `http://bff.test/api/v1/system/atproto-handoff/${encodeURIComponent(CODE)}/consume`,
        );
        expect((init as RequestInit).method).toBe('POST');
        // System-auth is added here — the mobile app never holds this token.
        expect(new Headers((init as RequestInit).headers).get('Authorization')).toBe(
            'Bearer test-system-token',
        );
        expect(JSON.parse((init as RequestInit).body as string)).toEqual({ verifier: VERIFIER });
    });

    it('400s a short verifier before reaching the BFF', async () => {
        const res = await POST(request({ code: CODE, verifier: 'short' }));

        expect(res.status).toBe(400);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('400s a malformed body', async () => {
        const res = await POST(request({ code: CODE }));
        expect(res.status).toBe(400);
    });

    it('collapses every BFF rejection to the same flat 400', async () => {
        // The BFF refuses to distinguish missing / expired / consumed / wrong
        // verifier so it can't be used as an oracle. Passing its status through
        // would undo that, so assert the responses are indistinguishable here.
        const bodies: string[] = [];
        for (const status of [400, 404, 500]) {
            fetchMock.mockResolvedValueOnce(
                new Response(JSON.stringify({ success: false }), { status }),
            );
            const res = await POST(request({ code: CODE, verifier: VERIFIER }));
            expect(res.status).toBe(400);
            bodies.push(await res.text());
        }
        expect(new Set(bodies).size).toBe(1);
    });

    it('502s when the BFF is unreachable', async () => {
        fetchMock.mockRejectedValueOnce(new Error('connection refused'));

        const res = await POST(request({ code: CODE, verifier: VERIFIER }));

        expect(res.status).toBe(502);
    });

    it('502s when the BFF returns 200 with no token', async () => {
        fetchMock.mockResolvedValueOnce(
            new Response(JSON.stringify({ success: true, data: {} }), { status: 200 }),
        );

        const res = await POST(request({ code: CODE, verifier: VERIFIER }));

        expect(res.status).toBe(502);
    });

    it('500s without reaching the network when the system token is unset', async () => {
        delete process.env.SYSTEM_AUTH_TOKEN;

        const res = await POST(request({ code: CODE, verifier: VERIFIER }));

        expect(res.status).toBe(500);
        expect(fetchMock).not.toHaveBeenCalled();
    });
});
