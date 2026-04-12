import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { getAdminAuth, isUsingEmulator } from '@/lib/firebase/admin';
import { getRedirectPath } from '@/lib/navigation';
import { SESSION_COOKIE_NAME } from '@/lib/constants';


/**
 * Layout for focus/distraction-free pages (onboarding, new prompt).
 * Uses server-side auth for consistent behavior without flash.
 */
export default async function FocusLayout({
  children
}: {
  children: React.ReactNode
}) {
  const sessionCookie = (await cookies()).get(SESSION_COOKIE_NAME)?.value;

  // Redirect to login if no session
  if (!sessionCookie) {
    return redirect(getRedirectPath(null));
  }

  // Verify the session is valid
  try {
    await getAdminAuth().verifySessionCookie(sessionCookie, !isUsingEmulator());
  } catch (error) {
    console.error('Invalid session cookie in focus layout:', error);
    return redirect(getRedirectPath(null));
  }

  return (
    <>
      {children}
    </>
  );
}
