'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useSearchParams } from 'next/navigation';
import { Button } from '@vox-pop/ui/components/ui/button';
import { Loader2, AtSign } from 'lucide-react';
import { toast } from 'sonner';
import { useAuthAdapter, useAuthState } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { describeAuthError } from '@vox-pop/web-auth/lib/auth/auth-error-messages';
import type { ProfileView } from 'shared/types/views';
import { getRedirectPath } from '@/lib/navigation';
import { api, ApiError } from '@vox-pop/bff-client/client';
import { APP_CONFIG } from '@vox-pop/bff-client/config/app';

/**
 * The "where does my account live" explainer, served by apps/public on the
 * marketing/capture origin. Absolute, built from PUBLIC_BASE_URL: apps/web runs
 * on `inbox.`, so a relative `/help/...` here resolves against the dashboard,
 * which serves no such route.
 */
const ACCOUNT_EXPLAINER_URL = `${APP_CONFIG.PUBLIC_BASE_URL}/help/where-your-account-lives`;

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

/*
 * The `sessionStorage` loop-breaker that used to live here is **gone**, removed
 * by credential-collapse phase 4. It is worth recording why it existed and what
 * removed it, because "delete the workaround" is only safe when the thing it
 * worked around is actually gone.
 *
 * It existed because this page decided "already signed in?" from
 * `vp_browser_token` — the only credential browser JS could read — while every
 * gate on the other side decided it from the HttpOnly `__session` JWT. Two
 * inputs that could disagree, and a disagreement here is an *infinite* redirect:
 * `/` bounces to `/login`, `/login` bounces to `/`, with no iteration counter
 * anywhere in the cycle. The breaker marked each bounce and, on seeing the user
 * come straight back, signed them out — one forced re-login instead of a hung
 * tab.
 *
 * Phase 4 deleted `vp_browser_token` and dropped `HttpOnly` from `__session`, so
 * both ends now read the same cookie and `decideSession` interprets it in one
 * place. The loop is not merely unlikely; the state that produced it cannot be
 * represented. A breaker for an unreachable state is a trap: it can only fire
 * spuriously, and firing means signing out a user who was fine.
 *
 * If a redirect loop ever appears again, do not restore this. It would mean two
 * gates disagreeing about one credential, which is a different bug in a
 * different place.
 */

interface BlueskyLoginWidgetProps {
  /** A ref to the heading element to focus on mount (accessibility). */
  headingRef?: React.RefObject<HTMLHeadingElement>;
  className?: string;
}

/** Messages for the `?error=` codes the AT Proto callback bounces back with. */
const CALLBACK_ERROR_MESSAGES: Record<string, string> = {
  atproto_token_missing: 'Sign-in timed out. Please try again.',
  atproto_signin_failed: 'Sign-in failed. Please try again.',
  atproto_invalid_state: 'Sign-in could not be verified. Please try again.',
  // Bluesky authenticated you fine; issuing the session afterwards did not.
  // Named separately because the recovery is different — retrying the same
  // second will fail the same way, and the cause is server-side (typically
  // apps/web and the BFF briefly disagreeing about the session contract
  // mid-deploy), not anything the user did.
  atproto_session_mint_failed:
    'Signed in, but we could not start your session. Please try again in a moment.',
  atproto_misconfig:
    'Signed in, but this app is misconfigured and cannot start a session.',
  atproto_account_disabled:
    'This account has been disabled. Contact support if you think this is a mistake.',
  atproto_account_deactivated:
    `This account was deactivated. Email ${APP_CONFIG.SUPPORT_EMAIL} if you want it restored.`,
};

/**
 * Inbox (creator dashboard) sign-in widget — AT Protocol only.
 *
 * The inbox authenticates creators exclusively via AT Protocol OAuth. The user
 * enters their handle; we hand off to the AT Proto OAuth redirect flow
 * (`authAdapter.signIn({ method: 'did-oauth' })` → `/api/v1/atproto/authorize-login`
 * → PDS → `/api/v1/atproto/callback`, which completes the login server-side).
 *
 * Phone/SMS is not a creator sign-in method. The phone primitives
 * (`usePhoneOtpFlow`, `HttpOtpAuthAdapter`) run on the BFF's Twilio Verify
 * endpoints and serve two live flows: the public reply gate in apps/public, and
 * adding a number to an existing account from Settings.
 *
 * ## Why the copy says ATmosphere and the file still says Bluesky
 *
 * Nothing in this flow is Bluesky-specific. `authorize-login` hands the typed
 * handle to `@atproto/oauth-client`, which resolves it to whatever PDS hosts
 * that account — a self-hosted one included. The old copy ("Sign in with
 * Bluesky", "Bluesky sign-in failed") described one popular host as if it were
 * the requirement, which undersold the product and, on a failure, told a user on
 * some other PDS that a service they do not use had broken.
 *
 * So the visible strings name the network (ATmosphere) and keep Bluesky as the
 * worked example — it is what nearly every account is on, and the placeholder
 * `you.bsky.social` does more for a first-time reader than a generic one would.
 * The identifiers here (`blueskyHandle`, this component's name) are untouched on
 * purpose: renaming them is a mechanical sweep across settings, mobile and the
 * auth adapters, and folding it into a copy change would bury the copy change.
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

  // Surface errors bounced back from the AT Proto callback. Set during render
  // when `?error=` changes, React's pattern for adjusting state to a prop, so
  // the message paints with the page rather than one render late. Later
  // `setGlobalError` calls (a new attempt) still replace it.
  const [shownParamError, setShownParamError] = useState<string | null>(null);
  if (paramError !== shownParamError) {
    setShownParamError(paramError);
    if (paramError) {
      setGlobalError(CALLBACK_ERROR_MESSAGES[paramError] ?? 'Sign-in error. Please try again.');
    }
  }

  // Send a signed-in creator onward.
  //
  // Full navigation (window.location.href) rather than a router push: the auth
  // adapter reads its credential once at construction, so the app has to boot
  // fresh for the destination to see the session.
  const bounceTo = useCallback((path: string) => {
    if (isRedirectingRef.current) return;
    isRedirectingRef.current = true;
    window.location.href = path;
  }, []);

  // If a signed-in creator lands on /login, work out where they belong and
  // bounce them onward.
  useEffect(() => {
    if (redirectPath && user) {
      bounceTo(redirectPath);
      return;
    }
    if (user && !isBlueskyLoading && !isRedirectingRef.current && !isCheckingAuth) {
      setIsCheckingAuth(true);
      const syncSessionAndRedirect = async () => {
        try {
          // No `POST /auth/session` here: the session cookies are issued by the
          // login callback and renewed by middleware, and that route only
          // answers DELETE. A POST would 405 on every visit to /login by an
          // already-signed-in creator — and the catch below would sign them
          // out.
          //
          // `GET /users/me` derives the uid from the verified token and returns
          // a Zod-validated ProfileView, or null when the account exists but
          // isn't onboarded yet (200, not 404 — see the BFF's users-me route).
          const userProfile = await authenticatedApi.getData<ProfileView | null>('/users/me');
          if (userProfile) {
            const returnUrl = paramRedirect;
            setRedirectPath(isValidRedirect(returnUrl) ? returnUrl : getRedirectPath(userProfile));
          } else {
            bounceTo('/onboard');
          }
        } catch (e) {
          console.error('Error syncing session or checking profile', e);
          setIsCheckingAuth(false);
          await authAdapter.signOut();
        }
      };
      void syncSessionAndRedirect();
    }
  }, [redirectPath, user, isBlueskyLoading, isCheckingAuth, authAdapter, authenticatedApi, paramRedirect, bounceTo]);

  const handleBlueskySignIn = useCallback(async () => {
    const handle = blueskyHandle.trim().replace(/^@/, '');
    if (!handle) {
      setGlobalError('Enter your handle (e.g. you.bsky.social)');
      return;
    }
    setIsBlueskyLoading(true);
    setGlobalError(null);
    try {
      const result = await authAdapter.signIn({ method: 'did-oauth', handle });
      if (!result.ok) {
        // Use the catalog copy rather than one flat string. Every failure here
        // used to read "Could not start Bluesky sign-in. Please try again." —
        // including a mistyped handle and a rate-limit, neither of which retrying
        // fixes. That opacity is what made a typo look like a Bluesky outage.
        setGlobalError(describeAuthError(result.error).message);
        return;
      }
      // Leaves the app for the PDS; the callback signs the user in and returns to /.
      if (result.value.method !== 'did-oauth') return;
      window.location.href = result.value.redirectUrl;
    } catch {
      setGlobalError('Could not start sign-in. Please try again.');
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
        // The route only exists outside production. A 404 means the dashboard
        // is running without the rest of the stack behind it.
        setGlobalError('Dev login is unavailable. Run the full stack: npm run dev:stack');
        toast.error('Dev login route not found');
      } else {
        setGlobalError('Dev login failed. Is the BFF running on :8091?');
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
          aria-label="Handle"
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
          Sign in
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

      {/*
        * Two sentences, deliberately in this order. A person with no account
        * needs ONE door, not a menu: "pick a PDS" is a choice they have no way
        * to make yet, and specs/positioning.md § 6 already settled that the word
        * itself does not belong in copy a podcaster reads. So Bluesky is named
        * as the concrete door and the plurality follows as a fact about the
        * network rather than as the instruction.
        */}
      <p className="text-2xs text-muted-foreground text-center">
        Don&apos;t have an account?{' '}
        <a href="https://bsky.app" target="_blank" rel="noopener noreferrer" className="underline">
          Create one on Bluesky
        </a>
        {' '}— it isn&apos;t the only host that works here.
      </p>
      <p className="text-2xs text-muted-foreground text-center">
        <a href={ACCOUNT_EXPLAINER_URL} className="underline">
          Why sign-in works this way
        </a>
      </p>
    </div>
  );
};

export default BlueskyLoginWidget;
