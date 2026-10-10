import 'server-only';
import { cache } from 'react';
import { redirect } from 'next/navigation';
import { requireSession } from '@/lib/auth/require-session';
import { serverProxy } from '@vox-pop/bff-client/server-proxy';
import { ServerProxyHttpError } from '@vox-pop/bff-client/server-proxy-http';
import { getRedirectPath } from '@/lib/navigation';

type UserProfile = NonNullable<
    Awaited<ReturnType<typeof serverProxy.users.getCachedUserByUid>>
>;

/**
 * Server-side guard for routes that require a *fully provisioned* user, not
 * just a valid session: verifies the session cookie (via `requireSession`),
 * loads the user's profile from the BFF, and bounces to the login/onboard flow if
 * it's missing. Returns the verified UID and the loaded profile so the caller
 * doesn't re-fetch.
 *
 * This is the shared form of the guard the (dashboard) layout and the settings
 * page each used to inline verbatim. Routes that must work *before* a profile
 * exists — notably `/onboard` — should use bare `requireSession` instead.
 *
 * Failure handling:
 *   - Profile doesn't exist (200 + null) → redirect to login.
 *   - The BFF rejected the credential (401/403) → redirect to login.
 *   - Anything else throws → rethrow, and let the error boundary render.
 *
 * That last branch used to redirect to `/onboard?error=invalid_profile`, which
 * mirrored the original (dashboard) layout. It was wrong, and it hid an outage
 * for a day. "The API refused this read" and "this person has not chosen a
 * username" are different facts, and only one of them is the user's to fix.
 *
 * The failure that proved it (2026-08-21): a rate limiter on the BFF collapsed
 * into a single platform-wide bucket, so `GET /users/me` started returning 429.
 * Every signed-in creator — existing accounts, handles claimed months ago — was
 * bounced into the onboarding wizard and asked to pick a username, with the
 * toast "We couldn't load your profile" as the only clue. The rate limit was
 * invisible; the account looked broken. A thrown error reaching the boundary
 * would have said "something went wrong, retry", which is both true and
 * actionable, and would have put the real message in the server logs.
 *
 * 401 and 403 keep redirecting, to LOGIN rather than onboard: a credential the
 * BFF will not accept is an ended session, and sending someone to sign in again
 * is the correct and useful answer to that.
 *
 * Neither branch clears a cookie. Both used to try, to break the "middleware
 * passes / layout rejects / redirect / loop" cycle — but Next throws on cookie
 * mutation during an RSC render, so the delete was swallowed and never did
 * anything. Middleware is what actually clears them; see `requireSession`.
 *
 * Wrapped in React `cache()` so a layout and the page it wraps can both call it
 * without re-running the profile fetch — same request-scoped dedup convention
 * as `requireSession` and the `getCached*` serverProxy methods.
 */
export const requireProfile = cache(async (): Promise<{ uid: string; profile: UserProfile }> => {
    const { uid } = await requireSession();

    let profile;
    try {
        profile = await serverProxy.users.getCachedUserByUid(uid);
    } catch (error) {
        // No `isRedirectError` guard is needed even though `redirect()` works by
        // throwing: the default branch below rethrows whatever it was handed, so
        // a redirect raised deeper in the stack passes through intact. The old
        // code needed one and did not have it — it *swallowed* every throw into
        // a redirect of its own.
        if (error instanceof ServerProxyHttpError && (error.status === 401 || error.status === 403)) {
            console.warn(
                `[requireProfile] BFF rejected the session (${error.status}); signing out`,
            );
            redirect(getRedirectPath(null));
        }

        // Everything else — 429, 5xx, a malformed envelope, a transport failure
        // — is a fault on our side of the line. Say so. Do NOT route the user
        // into onboarding: they may well have a perfectly good profile that we
        // simply failed to read, and asking them to re-pick a username they
        // already own is worse than admitting the error.
        console.error('[requireProfile] profile read failed:', error);
        throw error;
    }

    if (!profile) {
        // The session is valid but the account has no profile. Middleware
        // clears the cookies on the bounce; see `requireSession` on why the
        // best-effort `cookieStore.delete()` that used to sit here was a no-op
        // rather than a safeguard.
        redirect(getRedirectPath(null));
    }

    return { uid, profile };
});
