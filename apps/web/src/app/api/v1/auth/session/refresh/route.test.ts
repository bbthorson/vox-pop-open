// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

/**
 * The browser's own renewal path (collapse phase 3). Middleware renews on
 * document navigations; this covers the tab that never navigates and would
 * otherwise sit on an expired 15-minute JWT.
 *
 * The properties worth pinning here are the ones that would fail silently or
 * dangerously: the refresh token must never reach the response body, and a
 * rejected refresh must clear the cookies rather than leave the client looping
 * against a dead family.
 */

vi.mock('server-only', () => ({}));
vi.mock('@vox-pop/bff-client/security', () => ({
    verifyOrigin: vi.fn(() => null),
}));
vi.mock('@vox-pop/bff-client/rate-limit', () => ({
    rateLimit: vi.fn().mockResolvedValue(null),
    RATE_LIMITS: { auth: { limit: 5, windowMs: 60_000, bucket: 'auth' } },
}));
vi.mock('@vox-pop/bff-client/constants', () => ({
    SESSION_COOKIE_NAME: '__session',
    REFRESH_COOKIE_NAME: 'vp_refresh',
}));
vi.mock('@/lib/auth/server-login', () => ({
    refreshServerSession: vi.fn(),
    attachRefreshedCookies: vi.fn((res, pair) => {
        res.cookies.set('__session', pair.accessToken, { httpOnly: false });
        if (pair.refreshToken) res.cookies.set('vp_refresh', pair.refreshToken, { httpOnly: true });
        return res;
    }),
    clearLoginCookies: vi.fn((res) => {
        res.cookies.delete('__session');
        res.cookies.delete('vp_refresh');
        return res;
    }),
}));
vi.mock('@vox-pop/bff-client/logger', () => ({
    default: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
    correlationId: () => 'test-req-id',
}));

import { verifyOrigin } from '@vox-pop/bff-client/security';
import { rateLimit } from '@vox-pop/bff-client/rate-limit';
import { refreshServerSession, clearLoginCookies } from '@/lib/auth/server-login';
import { NextResponse } from 'next/server';
import * as route from './route';

const FRESH_PAIR = {
    accessToken: 'new-access-jwt',
    accessExpiresAt: new Date(Date.now() + 900_000).toISOString(),
    refreshToken: 'vpr_new',
    refreshExpiresAt: new Date(Date.now() + 432_000_000).toISOString(),
    audience: 'creator' as const,
};

/**
 * Invoke the route. `withErrorHandler` widens the return type to `Response`,
 * but every path here answers with a `NextResponse` — narrowing once keeps the
 * cookie assertions below readable.
 */
async function callRoute(req: NextRequest): Promise<NextResponse> {
    return (await route.POST(req, { params: Promise.resolve({}) })) as NextResponse;
}

function refreshRequest(cookies?: Record<string, string>): NextRequest {
    const req = new NextRequest('http://localhost/api/v1/auth/session/refresh', {
        method: 'POST',
        headers: { origin: 'http://localhost' },
    });
    for (const [name, value] of Object.entries(cookies ?? {})) {
        req.cookies.set(name, value);
    }
    return req;
}

describe('POST /api/v1/auth/session/refresh', () => {
    beforeEach(() => {
        vi.mocked(verifyOrigin).mockReturnValue(null);
        vi.mocked(rateLimit).mockResolvedValue(null);
        vi.mocked(refreshServerSession).mockResolvedValue({ ok: true, pair: FRESH_PAIR });
    });

    it('spends the refresh cookie and sets the renewed credentials', async () => {
        const res = await callRoute(refreshRequest({ vp_refresh: 'vpr_old' }));

        expect(refreshServerSession).toHaveBeenCalledWith('vpr_old');
        expect(res.status).toBe(200);
        expect(res.cookies.get('__session')?.value).toBe('new-access-jwt');
        expect(res.cookies.get('vp_refresh')?.value).toBe('vpr_new');
    });

    it('never puts the refresh token in the response body', async () => {
        // The whole point of separating the two credentials. A refresh token in
        // a readable body would be a 5-day credential handed to any XSS.
        const res = await callRoute(refreshRequest({ vp_refresh: 'vpr_old' }));

        const body = await res.json();
        expect(body).toEqual({
            success: true,
            data: { accessExpiresAt: FRESH_PAIR.accessExpiresAt },
        });
        expect(JSON.stringify(body)).not.toContain('vpr_');
        expect(JSON.stringify(body)).not.toContain('new-access-jwt');
    });

    it('401s and clears the cookies when the refresh is rejected', async () => {
        // Expired, unknown, or replayed. Leaving the cookies would put the
        // client in a renew-fail-renew loop against a family that is dead.
        vi.mocked(refreshServerSession).mockResolvedValue({ ok: false, reason: 'rejected' });

        const res = await callRoute(refreshRequest({ vp_refresh: 'vpr_burned' }));

        expect(res.status).toBe(401);
        expect(clearLoginCookies).toHaveBeenCalled();
        expect(res.cookies.get('__session')?.value).toBe('');
        expect(res.cookies.get('vp_refresh')?.value).toBe('');
    });

    it('503s without clearing cookies when refresh fails transiently', async () => {
        vi.mocked(refreshServerSession).mockResolvedValue({ ok: false, reason: 'transient' });

        const res = await callRoute(refreshRequest({ vp_refresh: 'vpr_live' }));

        expect(res.status).toBe(503);
        expect(clearLoginCookies).not.toHaveBeenCalled();
    });

    it('401s without calling the BFF when there is no refresh cookie', async () => {
        const res = await callRoute(refreshRequest());

        expect(res.status).toBe(401);
        expect(refreshServerSession).not.toHaveBeenCalled();
        expect(clearLoginCookies).toHaveBeenCalled();
    });

    it('rejects a cross-origin request before spending anything', async () => {
        // A GET would be CSRF-able from any page that can embed an image; POST
        // plus an origin check is what stops a drive-by from burning a
        // victim's refresh family.
        vi.mocked(verifyOrigin).mockReturnValue(
            NextResponse.json({ success: false }, { status: 403 }),
        );

        const res = await callRoute(refreshRequest({ vp_refresh: 'vpr_old' }));

        expect(res.status).toBe(403);
        expect(refreshServerSession).not.toHaveBeenCalled();
    });

    it('honours the rate limit before spending anything', async () => {
        vi.mocked(rateLimit).mockResolvedValue(
            NextResponse.json({ success: false }, { status: 429 }),
        );

        const res = await callRoute(refreshRequest({ vp_refresh: 'vpr_old' }));

        expect(res.status).toBe(429);
        expect(refreshServerSession).not.toHaveBeenCalled();
    });
});
