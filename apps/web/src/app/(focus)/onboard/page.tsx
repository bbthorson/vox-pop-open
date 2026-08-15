import { redirect } from 'next/navigation';
import { requireSession } from '@/lib/auth/require-session';
import { serverProxy } from '@vox-pop/bff-client/server-proxy';
import { getRedirectPath } from '@/lib/navigation';
import OnboardingFlow from '@/components/features/onboarding/OnboardingFlow';

export default async function OnboardPage() {
  const { uid: currentUserId } = await requireSession();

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
