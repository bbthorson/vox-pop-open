import { redirect } from 'next/navigation';
import { requireProfile } from '@/lib/auth/require-profile';
import { getRedirectPath } from '@/lib/navigation';
import AuthenticatedProviders from '@/components/layout/AuthenticatedProviders';

/**
 * Dashboard layout — server-side auth gate for the (dashboard) route group.
 *
 * Protection chain (runs in order):
 *   1. Middleware (middleware.ts) — fast short-circuit: redirects to /login
 *      if the __session cookie is missing entirely.
 *   2. This layout — `requireProfile` verifies the cookie signature and that
 *      the user profile exists in Firestore (clearing a stale cookie and
 *      bouncing to /login if it doesn't).
 *   3. Page-level — individual pages extract the verified UID for data fetching.
 *
 * The session/profile guard is shared with the settings page via
 * `requireProfile`; the only dashboard-specific step left here is the
 * "no handle yet → finish onboarding" redirect.
 */
export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { profile: userProfile } = await requireProfile();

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
