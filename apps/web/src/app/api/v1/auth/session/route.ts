'use server';

import { NextRequest } from 'next/server';
import { withErrorHandler } from '@vox-pop/web-api/withErrorHandler';
import { verifyOrigin } from '@vox-pop/web-api/security';
import { ensureSessionCookie } from '@vox-pop/web-api/session-management';
import { jsonData } from '@vox-pop/web-api/route-envelope';
import { SESSION_COOKIE_NAME } from '@vox-pop/web-api/constants';
import { rateLimit, RATE_LIMITS } from '@vox-pop/web-api/rate-limit';

/**
 * Creates or refreshes a session cookie.
 * @param {NextRequest} request - The incoming request.
 * @returns {Promise<Response>} A response object.
 */
async function postHandler(request: NextRequest) {
    // CSRF: verifyOrigin auto-skips Bearer requests (which session creation uses),
    // but still protects against cookie-only CSRF attacks.
    const csrfResult = verifyOrigin(request);
    if (csrfResult) return csrfResult;

    // Rate limit: 20 requests per minute by IP
    // This protects the expensive adminAuth.createSessionCookie operation from abuse
    const rateLimitResult = await rateLimit(request, RATE_LIMITS.burst);
    if (rateLimitResult) return rateLimitResult;

    return ensureSessionCookie(request);
}

/**
 * Deletes the session cookie when a user signs out.
 * Must be POST to enforce CSRF checks (GET logout is vulnerable to cross-site attacks).
 * @param {NextRequest} request - The incoming request.
 * @returns {Promise<Response>} A response object.
 */
async function deleteHandler(request: NextRequest) {
    const csrfResult = verifyOrigin(request);
    if (csrfResult) return csrfResult;

    const response = jsonData(null);
    response.cookies.delete(SESSION_COOKIE_NAME);
    return response;
}

export const POST = withErrorHandler(postHandler);
export const DELETE = withErrorHandler(deleteHandler);
