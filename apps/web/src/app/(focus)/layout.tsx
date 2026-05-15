import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { verifySessionCookie } from '@/lib/auth/session-verifier';
import { getRedirectPath } from '@/lib/navigation';
import { SESSION_COOKIE_NAME } from '@/lib/constants';
import AuthenticatedProviders from '@/components/layout/AuthenticatedProviders';


/**
 * Layout for focus/distraction-free pages (onboarding, new prompt, settings).
 * Uses server-side auth for consistent behavior without flash. Wraps children
 * in `AuthenticatedProviders` so `useAuth()` returns real values here —
 * settings + new-prompt + onboarding all need the live auth context.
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
    await verifySessionCookie(sessionCookie);
  } catch (error) {
    console.error('Invalid session cookie in focus layout:', error);
    return redirect(getRedirectPath(null));
  }

  return (
    <AuthenticatedProviders>
      {children}
    </AuthenticatedProviders>
  );
}
