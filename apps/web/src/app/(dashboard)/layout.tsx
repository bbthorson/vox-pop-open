import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { requireSession } from '@/lib/auth/require-session';
import { serverProxy } from '@/lib/api/server-proxy';
import { getRedirectPath } from '@/lib/navigation';
import { SESSION_COOKIE_NAME } from '@/lib/constants';
import AuthenticatedProviders from '@/components/layout/AuthenticatedProviders';

/**
 * Dashboard layout — server-side auth gate for the (dashboard) route group.
 *
 * Protection chain (runs in order):
 *   1. Middleware (middleware.ts) — fast short-circuit: redirects to /login
 *      if the __session cookie is missing entirely.
 *   2. This layout — verifies the cookie signature (via `requireSession`)
 *      and checks that the user profile exists in Firestore.
 *   3. Page-level — individual pages extract the verified UID for data fetching.
 *
 * If the session cookie exists but is invalid (expired, revoked, or tampered),
 * `requireSession` clears it and redirects to /login. This prevents "ghost
 * sessions" where the middleware passes (cookie exists) but the dashboard
 * renders empty because all server-side data fetches fail.
 */
export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { uid: currentUserId } = await requireSession();

  let userProfile;
  try {
    userProfile = await serverProxy.users.getCachedUserByUid(currentUserId);
  } catch (error) {
    console.error('Error fetching user data in layout:', error);
    return redirect(getRedirectPath(null, { error: 'invalid_profile' }));
  }

  // If the user doc doesn't exist, clear the stale cookie to break the loop:
  // middleware passes (cookie exists) → layout rejects (no profile) → redirect
  // to /login → back to /dashboard → loop.
  //
  // Mutating cookies during RSC render isn't always allowed by Next.js
  // (throws if headers have already streamed). Swallow so a thrown delete
  // doesn't shadow the redirect — same pattern as `requireSession`'s
  // invalid-cookie path.
  if (!userProfile) {
    const cookieStore = await cookies();
    try {
      cookieStore.delete(SESSION_COOKIE_NAME);
    } catch {
      // best-effort
    }
    return redirect(getRedirectPath(null));
  }

  // User exists but hasn't completed onboarding (no handle) — send to onboard.
  if (!userProfile.handle) {
    return redirect(getRedirectPath(userProfile));
  }

  return (
    <AuthenticatedProviders>
      {children}
    </AuthenticatedProviders>
  );
}
