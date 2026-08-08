'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useSearchParams } from 'next/navigation';
import { Button } from '@vox-pop/ui/components/ui/button';
import { Loader2, AtSign } from 'lucide-react';
import { toast } from 'sonner';
import { useAuthAdapter, useAuthState } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import type { ProfileView } from 'shared/types/views';
import { getRedirectPath } from '@/lib/navigation';
import { api, ApiError } from '@vox-pop/web-api/client';

// Validate redirect URLs: only allow relative paths to prevent open redirects.
// Absolute URLs (even https://) are rejected because an attacker could craft
// ?redirect=https://evil.com to send users to a malicious site after login.
// The regex rejects both `//evil.com` (protocol-relative) and `/\evil.com`
// (which Chrome et al. also treat as protocol-relative) — a single leading
// slash must be followed by a non-slash, non-backslash char.
const isValidRedirect = (url: string | null): boolean => {
  if (!url) return false;
  return url === '/' || /^\/[^/\\]/.test(url);
};

interface BlueskyLoginWidgetProps {
  /** A ref to the heading element to focus on mount (accessibility). */
  headingRef?: React.RefObject<HTMLHeadingElement>;
  className?: string;
}

/**
 * Inbox (creator dashboard) sign-in widget — AT Protocol / Bluesky only.
 *
 * The inbox authenticates creators exclusively via Bluesky OAuth. The user
 * enters their handle; we hand off to the AT Proto OAuth redirect flow
 * (`authAdapter.signIn({ method: 'did-oauth' })` → `/api/v1/atproto/authorize-login`
 * → PDS → `/api/v1/atproto/callback`, which completes the login server-side).
 *
 * Phone/SMS is not a sign-in method — anywhere. The phone-first `LoginWidget`
 * this replaced sat unrendered for a while as "the reference implementation for
 * a future MFA step-up"; it has been deleted along with Firebase phone auth,
 * which is what it was built on. The surviving phone primitives
 * (`usePhoneOtpFlow`, `HttpOtpAuthAdapter`) run on the BFF's Twilio Verify
 * endpoints and serve two live flows: the public reply gate in apps/public, and
 * adding a number to an existing account from Settings.
 */
const BlueskyLoginWidget: React.FC<BlueskyLoginWidgetProps> = ({ headingRef, className }) => {
  useEffect(() => {
    headingRef?.current?.focus();
  }, [headingRef]);

  const [blueskyHandle, setBlueskyHandle] = useState('');
  const [isBlueskyLoading, setIsBlueskyLoading] = useState(false);
  const [isDevLoading, setIsDevLoading] = useState(false);
  const [globalError, setGlobalError] = useState<string | null>(null);
  const [redirectPath, setRedirectPath] = useState<string | null>(null);
  const [isCheckingAuth, setIsCheckingAuth] = useState(false);
  const isRedirectingRef = useRef(false);

  const searchParams = useSearchParams();
  const paramRedirect = searchParams.get('redirect');
  const paramError = searchParams.get('error');

  const authAdapter = useAuthAdapter();
  const authState = useAuthState();
  const user = authState.status === 'signed-in' ? authState.user : null;
  const authenticatedApi = useAuthenticatedApi();

  // Surface errors bounced back from the AT Proto callback.
  useEffect(() => {
    if (!paramError) return;
    const messages: Record<string, string> = {
      atproto_token_missing: 'Bluesky sign-in timed out. Please try again.',
      atproto_signin_failed: 'Bluesky sign-in failed. Please try again.',
      atproto_invalid_state: 'Bluesky sign-in could not be verified. Please try again.',
    };
    setGlobalError(messages[paramError] ?? 'Sign-in error. Please try again.');
  }, [paramError]);

  // If a signed-in creator lands on /login, work out where they belong and
  // bounce them onward. Uses window.location.href (full navigation) so the
  // session cookie is attached to the request.
  useEffect(() => {
    if (redirectPath && user) {
      if (isRedirectingRef.current) return;
      isRedirectingRef.current = true;
      window.location.href = redirectPath;
      return;
    }
    if (user && !isBlueskyLoading && !isRedirectingRef.current && !isCheckingAuth) {
      setIsCheckingAuth(true);
      const syncSessionAndRedirect = async () => {
        try {
          // No `POST /auth/session` here any more. That call existed to trade a
          // Firebase ID token for a session cookie; since identity phase 2 the
          // cookies are issued by the login callback and renewed by middleware,
          // and the route only answers DELETE. Left in, it would 405 on every
          // visit to /login by an already-signed-in creator — and the catch
          // below would sign them out.
          //
          // `GET /users/me` derives the uid from the verified token and returns
          // a Zod-validated ProfileView, or null when the account exists but
          // isn't onboarded yet (200, not 404 — see the BFF's users-me route).
          const userProfile = await authenticatedApi.getData<ProfileView | null>('/users/me');
          if (userProfile) {
            const returnUrl = paramRedirect;
            setRedirectPath(isValidRedirect(returnUrl) ? returnUrl : getRedirectPath(userProfile));
          } else {
            isRedirectingRef.current = true;
            window.location.href = '/onboard';
          }
        } catch (e) {
          console.error('Error syncing session or checking profile', e);
          setIsCheckingAuth(false);
          await authAdapter.signOut();
        }
      };
      void syncSessionAndRedirect();
    }
  }, [redirectPath, user, isBlueskyLoading, isCheckingAuth, authAdapter, authenticatedApi, paramRedirect]);

  const handleBlueskySignIn = useCallback(async () => {
    const handle = blueskyHandle.trim().replace(/^@/, '');
    if (!handle) {
      setGlobalError('Enter your Bluesky handle (e.g. you.bsky.social)');
      return;
    }
    setIsBlueskyLoading(true);
    setGlobalError(null);
    try {
      const result = await authAdapter.signIn({ method: 'did-oauth', handle });
      if (!result.ok) {
        setGlobalError('Could not start Bluesky sign-in. Please try again.');
        return;
      }
      // Leaves the app for the PDS; the callback signs the user in and returns to /.
      if (result.value.method !== 'did-oauth') return;
      window.location.href = result.value.redirectUrl;
    } catch {
      setGlobalError('Could not start Bluesky sign-in. Please try again.');
    } finally {
      setIsBlueskyLoading(false);
    }
  }, [authAdapter, blueskyHandle]);

  // Development convenience: bypass Bluesky OAuth via the emulator dev-login.
  const handleDevLogin = useCallback(async () => {
    if (process.env.NODE_ENV !== 'development') return;
    setIsDevLoading(true);
    setGlobalError(null);
    try {
      await api.internal.post('/auth/dev-login');
      toast.success('Dev login successful!');
      // Hard navigation, not router.push: the auth adapter reads the browser
      // token cookie once at construction, so the app has to boot fresh for the
      // new session to be picked up. A soft push leaves it signed out.
      window.location.href = '/';
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        setGlobalError('Dev login requires Firebase emulators. Run: npm run dev:emulators');
        toast.error('Emulators not running');
      } else {
        setGlobalError('Dev login failed. Are emulators running?');
        toast.error('Dev login failed');
      }
    } finally {
      setIsDevLoading(false);
    }
  }, []);

  if (isCheckingAuth) {
    return (
      <div className={`w-full ${className || ''}`}>
        <div className="flex flex-col items-center justify-center py-8 space-y-4">
          <Loader2 className="h-12 w-12 animate-spin text-primary" />
          <p className="text-muted-foreground">Checking your session...</p>
        </div>
      </div>
    );
  }

  return (
    <div className={`w-full space-y-4 ${className || ''}`}>
      <div className="space-y-2">
        <input
          type="text"
          placeholder="you.bsky.social"
          value={blueskyHandle}
          onChange={(e) => setBlueskyHandle(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') void handleBlueskySignIn(); }}
          className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
          aria-label="Bluesky handle"
          autoFocus
        />
        {globalError && <p className="text-sm text-destructive">{globalError}</p>}
        <Button
          type="button"
          className="w-full"
          disabled={isBlueskyLoading || !blueskyHandle.trim()}
          onClick={() => void handleBlueskySignIn()}
        >
          {isBlueskyLoading
            ? <Loader2 className="animate-spin h-4 w-4 mr-2" />
            : <AtSign className="h-4 w-4 mr-2" />}
          Sign in with Bluesky
        </Button>
      </div>

      {process.env.NODE_ENV === 'development' && (
        <Button
          type="button"
          variant="secondary"
          disabled={isDevLoading}
          className="w-full"
          onClick={() => void handleDevLogin()}
        >
          {isDevLoading ? <Loader2 className="animate-spin h-5 w-5" /> : 'Dev Login (emulator)'}
        </Button>
      )}

      <p className="text-2xs text-muted-foreground text-center">
        Don&apos;t have a Bluesky account?{' '}
        <a href="https://bsky.app" target="_blank" rel="noopener noreferrer" className="underline">
          Create one
        </a>
      </p>
    </div>
  );
};

export default BlueskyLoginWidget;
