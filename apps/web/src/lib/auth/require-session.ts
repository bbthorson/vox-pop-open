import 'server-only';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { verifySessionCookie, type VerifiedSession } from '@/lib/auth/session-verifier';
import { SESSION_COOKIE_NAME } from '@/lib/constants';
import { getRedirectPath } from '@/lib/navigation';

/**
 * Server-side guard: read the session cookie, verify it, and return the
 * decoded session. If the cookie is missing or verification throws, bounces
 * the request to the login flow instead of letting the render crash.
 *
 * Replaces the `verifySessionCookie(sessionCookie!)` non-null-assertion
 * pattern, which throws jose's `ERR_JWS_INVALID` ("Compact JWS must be a
 * string or Uint8Array") when the cookie is absent — that surfaced in App
 * Hosting logs as an opaque RSC render error rather than a clean redirect
 * (observed 2026-05-24 on `/settings` and `/dashboard`). Pages and layouts
 * that need the verified UID/claims should call this instead of repeating
 * the guard inline.
 */
export async function requireSession(): Promise<VerifiedSession> {
    const sessionCookie = (await cookies()).get(SESSION_COOKIE_NAME)?.value;
    if (!sessionCookie) {
        redirect(getRedirectPath(null));
    }
    try {
        return await verifySessionCookie(sessionCookie);
    } catch (error) {
        console.error('Error verifying session cookie:', error);
        redirect(getRedirectPath(null));
    }
}
