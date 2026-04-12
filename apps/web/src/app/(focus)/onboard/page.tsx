import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { getAdminAuth, isUsingEmulator } from '@/lib/firebase/admin';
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
    const decodedToken = await getAdminAuth().verifySessionCookie(sessionCookie, !isUsingEmulator());
    currentUserId = decodedToken.uid;
  } catch (error) {
    console.error('Error verifying session cookie:', error);
    return redirect('/login');
  }

  // Check if user already has a handle
  try {
    const profileUser = await serverProxy.users.getUserDataByUid(currentUserId);
    if (profileUser) {
      const path = getRedirectPath(profileUser);
      if (path !== '/onboard') {
        return redirect(path);
      }
    }
  } catch (error) {
    console.error('Error fetching user data:', error);
  }

  return (
    <OnboardingFlow />
  );
}
