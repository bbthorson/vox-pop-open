import { requireSession } from '@/lib/auth/require-session';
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
  await requireSession();

  return (
    <AuthenticatedProviders>
      {children}
    </AuthenticatedProviders>
  );
}
