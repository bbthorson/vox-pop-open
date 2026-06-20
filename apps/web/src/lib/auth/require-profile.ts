import 'server-only';
import { cache } from 'react';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { requireSession } from '@/lib/auth/require-session';
import { serverProxy } from '@vox-pop/web-api/server-proxy';
import { getRedirectPath } from '@/lib/navigation';
import { SESSION_COOKIE_NAME } from '@vox-pop/web-api/constants';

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
 *   - Profile doesn't exist → clear the stale cookie (breaks the "middleware
 *     passes / layout rejects / redirect / loop" cycle) and redirect to login.
 *
 * Cookie deletion during RSC render isn't always permitted by Next.js (throws
 * once headers have streamed), so it's best-effort — a thrown delete must not
 * shadow the redirect.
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
        const cookieStore = await cookies();
        try {
            cookieStore.delete(SESSION_COOKIE_NAME);
        } catch {
            // best-effort
        }
        redirect(getRedirectPath(null));
    }

    return { uid, profile };
});
