import 'server-only';
import { cache } from 'react';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { verifySessionCookie, type VerifiedSession } from '@vox-pop/bff-client/session-verifier';
import { SESSION_COOKIE_NAME } from '@vox-pop/bff-client/constants';
import { getRedirectPath } from '@/lib/navigation';

/**
 * Server-side guard: read the session cookie, verify it, and return the
 * decoded session. If the cookie is missing or verification throws, bounces
 * the request to the login flow instead of letting the render crash.
 *
 * Wrapped in React `cache()` so the cookie verification runs at most once per
 * request even when several layouts/pages call it (e.g. the (dashboard) layout
 * and the dashboard page, or `requireProfile` plus the settings page) — same
 * request-scoped dedup convention as the `getCached*` serverProxy methods.
 *
 * On verification failure, the stale cookie is best-effort-cleared so
 * middleware won't pass it through again — breaks the "ghost session" loop
 * where the cookie exists but is unusable (expired, revoked, tampered).
 *
 * Replaces the `verifySessionCookie(sessionCookie!)` non-null-assertion
 * pattern, which throws jose's `ERR_JWS_INVALID` ("Compact JWS must be a
 * string or Uint8Array") when the cookie is absent — that surfaced in App
 * Hosting logs as an opaque RSC render error rather than a clean redirect
 * (observed 2026-05-24 on `/settings` and `/dashboard`). All pages and
 * layouts that need a verified session should call this instead of
 * repeating the guard inline.
 */
export const requireSession = cache(async (): Promise<VerifiedSession> => {
    const cookieStore = await cookies();
    const sessionCookie = cookieStore.get(SESSION_COOKIE_NAME)?.value;
    if (!sessionCookie) {
        redirect(getRedirectPath(null));
    }
    try {
        return await verifySessionCookie(sessionCookie);
    } catch (error) {
        console.error('Invalid session cookie:', error);
        // No `cookieStore.delete()` here. There used to be one, wrapped in a
        // try/catch because Next throws on cookie mutation during an RSC
        // render — which meant it was a no-op that *read* as working code, the
        // worst kind of cleanup. Middleware clears the cookies on the way out
        // (`decideSession` → `bounceToLogin`), which is the only place in a
        // Next request that can actually write one.
        redirect(getRedirectPath(null));
    }
});
