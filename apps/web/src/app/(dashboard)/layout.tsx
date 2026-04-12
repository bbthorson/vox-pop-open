import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { getAdminAuth, isUsingEmulator } from '@/lib/firebase/admin';
import { serverProxy } from '@/lib/api/server-proxy';
import { getRedirectPath } from '@/lib/navigation';
import { SESSION_COOKIE_NAME } from '@/lib/constants';

/**
 * Dashboard layout — server-side auth gate for the (dashboard) route group.
 *
 * Protection chain (runs in order):
 *   1. Middleware (middleware.ts) — fast short-circuit: redirects to /login
 *      if the __session cookie is missing entirely.
 *   2. This layout — verifies the cookie signature with Firebase Admin SDK
 *      and checks that the user profile exists in Firestore.
 *   3. Page-level — individual pages extract the verified UID for data fetching.
 *
 * If the session cookie exists but is invalid (expired, revoked, or tampered),
 * this layout clears it and redirects to /login. This prevents "ghost sessions"
 * where the middleware passes (cookie exists) but the dashboard renders empty
 * because all server-side data fetches fail.
 */
export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const cookieStore = await cookies();
  const sessionCookie = cookieStore.get(SESSION_COOKIE_NAME)?.value;

  if (!sessionCookie) {
    return redirect(getRedirectPath(null));
  }

  let currentUserId: string;
  try {
    const decodedToken = await getAdminAuth().verifySessionCookie(sessionCookie, !isUsingEmulator());
    currentUserId = decodedToken.uid;
  } catch (error) {
    const e = error as { code?: string; message?: string };
    console.error('Invalid session cookie:', e.code, e.message);

    // Clear the stale/invalid cookie so middleware won't pass it through again.
    // This breaks the "ghost session" loop where the cookie exists but is unusable.
    cookieStore.delete(SESSION_COOKIE_NAME);

    return redirect(getRedirectPath(null));
  }

  // TODO(decoupling): Replace direct service call with API fetch when frontend/backend are split
  // We use serverProxy to deduplicate this
  // Firestore read with child pages that need the same user profile.
  let userProfile;
  try {
    userProfile = await serverProxy.users.getCachedUserByUid(currentUserId);
  } catch (error) {
    console.error('Error fetching user data in layout:', error);
    return redirect(getRedirectPath(null, { error: 'invalid_profile' }));
  }

  // If the user doc doesn't exist (e.g. anonymous session cookie leaked through),
  // clear the stale cookie to break the loop: middleware passes (cookie exists) →
  // layout rejects (no profile) → redirect to /login → back to /dashboard → loop.
  if (!userProfile) {
    cookieStore.delete(SESSION_COOKIE_NAME);
    return redirect(getRedirectPath(null));
  }

  // User exists but hasn't completed onboarding (no handle) — send to onboard.
  if (!userProfile.handle) {
    return redirect(getRedirectPath(userProfile));
  }

  return (
    <>
      {children}
    </>
  );
}
