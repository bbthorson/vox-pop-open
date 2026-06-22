import { NextRequest } from 'next/server';
import { rateLimit, RATE_LIMITS } from '@vox-pop/web-api/rate-limit';
import { jsonData, jsonError } from '@vox-pop/web-api/route-envelope';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/atproto/consume-token
 *
 * One-shot endpoint for the AT Proto login completion page.
 *
 * Reads the `__atproto_pending_token` HttpOnly cookie set by the callback
 * route, returns it as JSON, and immediately clears the cookie. The client
 * calls `signInWithCustomToken(auth, token)` to complete Firebase sign-in.
 *
 * Returns 400 if the cookie is missing or expired — the completion page
 * redirects to `/login?error=atproto_token_missing` in that case.
 */
export async function GET(req: NextRequest) {
    const rateLimitResult = await rateLimit(req, RATE_LIMITS.burst);
    if (rateLimitResult) return rateLimitResult;

    const token = req.cookies.get('__atproto_pending_token')?.value;

    if (!token) {
        return jsonError('No pending token', 400);
    }

    const response = jsonData({ customToken: token });
    // Clear the cookie immediately — single-use
    response.cookies.set('__atproto_pending_token', '', {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        maxAge: 0,
        path: '/',
    });
    return response;
}
