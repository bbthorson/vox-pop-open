import 'server-only';
import { cache } from 'react';
import { redirect } from 'next/navigation';
import { requireSession } from '@/lib/auth/require-session';
import { serverProxy } from '@vox-pop/bff-client/server-proxy';
import { getRedirectPath } from '@/lib/navigation';

type UserProfile = NonNullable<
    Awaited<ReturnType<typeof serverProxy.users.getCachedUserByUid>>
>;

/**
 * Server-side guard for routes that require a *fully provisioned* user, not
 * just a valid session: verifies the session cookie (via `requireSession`),
 * loads the user's Firestore profile, and bounces to the login/onboard flow if
 * it's missing. Returns the verified UID and the loaded profile so the caller
 * doesn't re-fetch.
 *
 * This is the shared form of the guard the (dashboard) layout and the settings
 * page each used to inline verbatim. Routes that must work *before* a profile
 * exists — notably `/onboard` — should use bare `requireSession` instead.
 *
 * Failure handling mirrors the original (dashboard) layout exactly:
 *   - Profile fetch throws  → redirect to onboard with `?error=invalid_profile`.
 *   - Profile doesn't exist → redirect to login.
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
        console.error('Error fetching user profile:', error);
        redirect(getRedirectPath(null, { error: 'invalid_profile' }));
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
