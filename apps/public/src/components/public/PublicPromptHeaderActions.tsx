'use client';

import React from 'react';
import Link from 'next/link';
import { User, LogIn } from 'lucide-react';
import { Button } from '@vox-pop/ui/components/ui/button';
import { APP_CONFIG } from '@vox-pop/web-api/config/app';
import { useAuthState } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';

/**
 * Centered @handle link for the header on public prompt pages.
 * Links to the user's public profile.
 */
export function PublicPromptHeaderHandle({ handle }: { handle: string }) {
  return (
    <Link
      href={`/@${handle}`}
      className="text-sm font-medium text-foreground hover:text-primary transition-colors"
    >
      @{handle}
    </Link>
  );
}

/**
 * Login/profile action for the right side of the header on public pages.
 * Shows a profile icon linking to dashboard if authenticated,
 * or a sign-in link if not.
 *
 * Both destinations live on the INBOX origin (apps/web), not this app — so
 * they're absolute `<a>` hrefs, not `next/link`. A relative `/login` here
 * resolves against `prompts.voxpop.audio`, which has no such route: it falls
 * through to the `[handle]` catch-all, fails handle resolution, and 404s. See
 * `APP_CONFIG.INBOX_BASE_URL`.
 */
export function PublicPageHeaderAction() {
  // Read-state migration onto the AuthPort (Phase C). `useAuthState()`'s
  // server/first-paint snapshot is `signed-out`, so we branch on
  // `signed-in` vs. not — no `hydrating → null` branch is needed (and it
  // would add an extra transition). On anonymous routes the stub adapter
  // reports `signed-out` → "Sign in" (unchanged). On an authed route the
  // worst case is a brief "Sign in" before the adapter settles to
  // `signed-in` → the dashboard icon — acceptable for a header affordance.
  const authState = useAuthState();

  if (authState.status === 'signed-in') {
    return (
      <Button variant="ghost" size="icon" asChild title="My Dashboard" aria-label="My Dashboard">
        <a href={`${APP_CONFIG.INBOX_BASE_URL}/dashboard`}>
          <User className="h-5 w-5" />
        </a>
      </Button>
    );
  }

  return (
    <Button variant="ghost" size="sm" asChild>
      <a href={`${APP_CONFIG.INBOX_BASE_URL}/login`} className="flex items-center gap-1.5">
        <LogIn className="h-4 w-4" />
        <span className="hidden sm:inline">Sign in</span>
      </a>
    </Button>
  );
}
