import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { verifySessionCookie } from '@/lib/auth/session-verifier';
import { serverProxy } from '@/lib/api/server-proxy';
import { getRedirectPath } from '@/lib/navigation';
import { SESSION_COOKIE_NAME } from '@/lib/constants';
import OnboardingFlow from '@/components/features/onboarding/OnboardingFlow';

export default async function OnboardPage() {
  const sessionCookie = (await cookies()).get(SESSION_COOKIE_NAME)?.value;
  if (!sessionCookie) {
    return redirect('/login');
  }

  let currentUserId: string;
  try {
    const session = await verifySessionCookie(sessionCookie);
    currentUserId = session.uid;
  } catch (error) {
    console.error('Error verifying session cookie:', error);
    return redirect('/login');
  }

  // Check if the user is already onboarded — if so, bounce to /dashboard.
  //
  // IMPORTANT: `redirect()` must live OUTSIDE the try/catch. Next.js's
  // `redirect()` works by throwing a sentinel error with digest
  // `NEXT_REDIRECT;...` that the framework catches at the top of the render
  // to issue the HTTP redirect. Wrapping it in try/catch swallows that
  // error, the page falls through to render <OnboardingFlow />, and an
  // already-onboarded user gets stuck in a /dashboard ↔ /onboard loop (the
  // dashboard layout redirects here because of a stale prefetch / cached
  // "no handle" RSC payload, and /onboard fails to bounce back).
  // Mirrors the same pattern used in (dashboard)/layout.tsx.
  let profileUser;
  try {
    profileUser = await serverProxy.users.getUserDataByUid(currentUserId);
  } catch (error) {
    console.error('Error fetching user data:', error);
    // Fall through to render OnboardingFlow — if we can't read the profile,
    // letting the user (re-)complete onboarding is safer than dead-ending.
  }
  if (profileUser) {
    const path = getRedirectPath(profileUser);
    if (path !== '/onboard') {
      return redirect(path);
    }
  }

  return (
    <OnboardingFlow />
  );
}
