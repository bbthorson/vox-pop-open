'use client';

import React from 'react';
import Link from 'next/link';
import { User, LogIn } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/components/auth/FirebaseAuthProvider';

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
 */
export function PublicPageHeaderAction() {
  const { user, loading } = useAuth();

  if (loading) return null;

  if (user && !user.isAnonymous) {
    return (
      <Button variant="ghost" size="icon" asChild title="My Dashboard" aria-label="My Dashboard">
        <Link href="/dashboard">
          <User className="h-5 w-5" />
        </Link>
      </Button>
    );
  }

  return (
    <Button variant="ghost" size="sm" asChild>
      <Link href="/login" className="flex items-center gap-1.5">
        <LogIn className="h-4 w-4" />
        <span className="hidden sm:inline">Sign in</span>
      </Link>
    </Button>
  );
}
