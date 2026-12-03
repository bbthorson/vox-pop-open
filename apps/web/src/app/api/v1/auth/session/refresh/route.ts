'use server';

import { NextRequest } from 'next/server';
import { withErrorHandler } from '@vox-pop/bff-client/withErrorHandler';
import { verifyOrigin } from '@vox-pop/bff-client/security';
import { jsonData, jsonError } from '@vox-pop/bff-client/route-envelope';
import { rateLimit, RATE_LIMITS } from '@vox-pop/bff-client/rate-limit';
import { REFRESH_COOKIE_NAME } from '@vox-pop/bff-client/constants';
import {
    attachRefreshedCookies,
    clearLoginCookies,
    refreshServerSession,
} from '@/lib/auth/server-login';

/**
 * `POST /api/v1/auth/session/refresh` — renew this browser's session.
 *
 * ## Why this route exists at all
 *
 * Middleware already renews sessions, but only on **document navigations** (see
 * `isDocumentNavigation`), and that was sufficient for exactly as long as the
 * browser's credential was the 30-day opaque `vps_` bearer: it outlived any
 * plausible tab, so a session could not lapse while someone was looking at it.
 *
 * Collapse phase 3 put the 15-minute session JWT in that cookie instead, which
 * breaks the assumption outright. A creator who opens the dashboard and stays
 * there — reading replies, playing audio, typing — makes `authenticatedApi`
 * calls without ever triggering a navigation, and after fifteen minutes every
 * one of them would 401 against a perfectly healthy session whose refresh token
 * middleware was never going to be asked to spend.
 *
 * So the browser needs a renewal path it can reach on its own, and this is it.
 * The refresh token is HttpOnly by design, so the browser cannot spend it
 * directly; it asks this same-origin route to do it, and the route hands back
 * only an expiry. **The refresh token itself is never in the response body** —
 * it goes back the way it came, in an HttpOnly cookie. A refresh token in a
 * readable response would defeat the entire point of separating the two
 * credentials.
 *
 * ## Contention is the caller's problem, and it is handled
 *
 * Several concurrent 401s can each decide to renew. Rotation with reuse
 * detection treats a replayed token as theft and burns the whole family, so a
 * thundering herd here does not merely waste calls — it logs the user out. Two
 * things prevent that: `SessionTokenAuthAdapter` single-flights its renewals so
 * this route sees one call per browser rather than one per in-flight request,
 * and the BFF's 30-second grace window absorbs whatever still races through
 * (`refresh-tokens.ts`). The adapter is the primary defence; the grace window is
 * what makes it survivable rather than exact.
 *
 * ## Method and CSRF
 *
 * POST, not GET, and origin-checked: this mutates session state, and a GET
 * would be triggerable from any page that can embed an image pointing at it.
 * Rate-limited on the `auth` preset — a bounded renewal path is still a path an
 * attacker can hammer to burn a victim's refresh family.
 */
async function postHandler(request: NextRequest) {
    const csrfResult = verifyOrigin(request);
    if (csrfResult) return csrfResult;

    const rateLimitResult = await rateLimit(request, RATE_LIMITS.auth);
    if (rateLimitResult) return rateLimitResult;

    const refreshToken = request.cookies.get(REFRESH_COOKIE_NAME)?.value;
    if (!refreshToken) {
        // No refresh cookie: this browser was never signed in, or was signed
        // out. Clear the rest so a half-set of cookies cannot keep the client
        // believing it has a session to renew.
        return clearLoginCookies(jsonError('No session to refresh', 401, 'NO_SESSION'));
    }

    const result = await refreshServerSession(refreshToken);

    if (!result.ok) {
        if (result.reason === 'transient') {
            return jsonError('Session refresh temporarily unavailable', 503, 'REFRESH_UNAVAILABLE');
        }
        // Expired, unknown, or replayed. All three mean this credential can
        // never work again, so the cookies go — leaving them would put the
        // client in a renew-fail-renew loop against a dead family. The BFF
        // distinguishes the reasons in its own logs, where `reused` is a
        // security event; the client only needs "sign in again".
        return clearLoginCookies(jsonError('Session refresh rejected', 401, 'REFRESH_REJECTED'));
    }

    // `attachRefreshedCookies` writes all three, including the readable copy of
    // the new access token — which is the value the calling adapter will read
    // back out on its next `getToken()`.
    return attachRefreshedCookies(
        jsonData({ accessExpiresAt: result.pair.accessExpiresAt }),
        result.pair,
        request.nextUrl.protocol === 'https:',
    );
}

export const POST = withErrorHandler(postHandler);
