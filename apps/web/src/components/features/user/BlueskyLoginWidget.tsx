'use client';

import React, { useState, useEffect, useRef, useCallback, useId, useSyncExternalStore } from 'react';
import { useSearchParams } from 'next/navigation';
import {
  AuthError,
  createSignInController,
  type HandleSuggestion,
  type RecentAccount,
  type SignInController,
  type SignInState,
} from '@bbthorson/atproto-cf-auth/client';
import { Button } from '@vox-pop/ui/components/ui/button';
import { Avatar, AvatarFallback, AvatarImage } from '@vox-pop/ui/components/ui/avatar';
import { cn } from '@vox-pop/ui/lib/utils';
import { Loader2, AtSign, X } from 'lucide-react';
import { toast } from 'sonner';
import { useAuthAdapter, useAuthState } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { describeAuthError } from '@vox-pop/web-auth/lib/auth/auth-error-messages';
import type { ProfileView } from 'shared/types/views';
import { getRedirectPath } from '@/lib/navigation';
import { isSafeRedirectPath } from '@/lib/safe-redirect';
import { api, ApiError } from '@vox-pop/bff-client/client';
import { APP_CONFIG } from '@vox-pop/bff-client/config/app';
import { getRecentAccounts } from '@/lib/atproto/recent-accounts';

/**
 * The "where does my account live" explainer, served by apps/public on the
 * marketing/capture origin. Absolute, built from PUBLIC_BASE_URL: apps/web runs
 * on `inbox.`, so a relative `/help/...` here resolves against the dashboard,
 * which serves no such route.
 */
const ACCOUNT_EXPLAINER_URL = `${APP_CONFIG.PUBLIC_BASE_URL}/help/where-your-account-lives`;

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

/** What the widget shows before the controller exists (SSR and the first paint). */
const INITIAL_SIGN_IN_STATE: SignInState = {
  query: '',
  suggestions: [],
  activeIndex: -1,
  accounts: [],
  status: 'idle',
  error: null,
  pending: null,
};
const noSubscribe = () => () => {};
const initialSnapshot = () => INITIAL_SIGN_IN_STATE;

/**
 * The library's headless sign-in controller (typeahead, remembered accounts,
 * validation, one sign-in at a time), read through `useSyncExternalStore`.
 *
 * Created in an effect rather than during render: it registers a `pageshow`
 * listener and subscribes to the accounts store, and Strict Mode's mount →
 * unmount → mount would otherwise leave the second mount holding a destroyed
 * controller. `signIn` reads the latest callback through a ref, so the
 * controller never needs recreating.
 */
function useSignInController(
  signIn: (identifier: string) => Promise<void>,
): [SignInState, SignInController | null] {
  const signInRef = useRef(signIn);
  useEffect(() => {
    signInRef.current = signIn;
  }, [signIn]);
  const [controller, setController] = useState<SignInController | null>(null);
  useEffect(() => {
    const created = createSignInController({
      signIn: (identifier) => signInRef.current(identifier),
      accounts: getRecentAccounts(),
      // Bluesky's public AppView sees what's typed into this field, as Bluesky's
      // own sign-in does. Disclosed on apps/public's subprocessors page.
      typeahead: true,
      toError: (error) =>
        error instanceof AuthError ? error : new AuthError('authorize_failed', 'Could not start sign-in. Please try again.'),
    });
    setController(created);
    return () => created.destroy();
  }, []);
  const state = useSyncExternalStore(
    controller?.subscribe ?? noSubscribe,
    controller?.getState ?? initialSnapshot,
    initialSnapshot,
  );
  return [state, controller];
}

/**
 * The library's default copy names Bluesky; this app names the network. Every
 * other code's message is already host-neutral or is ours (thrown from
 * `signIn` below with `describeAuthError`'s copy).
 */
function errorMessage(error: AuthError): string {
  if (error.code === 'invalid_handle') {
    return "That doesn't look like a handle. Try something like you.bsky.social.";
  }
  return error.message;
}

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
 * The identifiers here (this component's name) are untouched on
 * purpose: renaming them is a mechanical sweep across settings, mobile and the
 * auth adapters, and folding it into a copy change would bury the copy change.
 */
const BlueskyLoginWidget: React.FC<BlueskyLoginWidgetProps> = ({ headingRef, className }) => {
  useEffect(() => {
    headingRef?.current?.focus();
  }, [headingRef]);

  const [isDevLoading, setIsDevLoading] = useState(false);
  const [devError, setDevError] = useState<string | null>(null);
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

  // Hands the handle to the AT Proto OAuth redirect. The controller has already
  // normalised and checked it, and stays "loading" while the browser leaves.
  const signIn = useCallback(async (handle: string) => {
    const result = await authAdapter.signIn({ method: 'did-oauth', handle });
    if (!result.ok) {
      // Use the catalog copy rather than one flat string. Every failure here
      // used to read "Could not start Bluesky sign-in. Please try again." —
      // including a mistyped handle and a rate-limit, neither of which retrying
      // fixes. That opacity is what made a typo look like a Bluesky outage.
      throw new AuthError('authorize_failed', describeAuthError(result.error).message);
    }
    if (result.value.method !== 'did-oauth') throw new AuthError('authorize_failed', 'Could not start sign-in. Please try again.');
    // Leaves the app for the PDS; the callback signs the user in and returns to /.
    window.location.href = result.value.redirectUrl;
  }, [authAdapter]);
  const [signInState, controller] = useSignInController(signIn);
  const isBlueskyLoading = signInState.status === 'loading';

  // Surface errors bounced back from the AT Proto callback, once the controller
  // exists. A later attempt (typing, or signing in again) replaces it.
  useEffect(() => {
    if (controller && paramError) {
      controller.setError(
        new AuthError('callback_failed', CALLBACK_ERROR_MESSAGES[paramError] ?? 'Sign-in error. Please try again.'),
      );
    }
  }, [controller, paramError]);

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
            setRedirectPath(isSafeRedirectPath(returnUrl, window.location.origin) ? returnUrl : getRedirectPath(userProfile));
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

  // Development convenience: bypass Bluesky OAuth via the emulator dev-login.
  const handleDevLogin = useCallback(async () => {
    if (process.env.NODE_ENV !== 'development') return;
    setIsDevLoading(true);
    setDevError(null);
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
        setDevError('Dev login is unavailable. Run the full stack: npm run dev:stack');
        toast.error('Dev login route not found');
      } else {
        setDevError('Dev login failed. Is the BFF running on :8091?');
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
      {/* Before the controller mounts (SSR, first paint) the form renders inert,
          so the layout doesn't jump when it arrives. */}
      <SignInForm state={signInState} controller={controller} />
      {devError && <p className="text-sm text-destructive">{devError}</p>}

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

const LABEL = 'Your Bluesky or ATmosphere handle';

/**
 * The handle form: remembered accounts as one-tap cards, an "or" divider, and
 * a handle field whose typeahead suggests accounts with their avatars. All the
 * behaviour is the controller's; this is markup and keyboard wiring.
 */
function SignInForm({ state, controller }: { state: SignInState; controller: SignInController | null }) {
  const id = useId();
  const inputId = `${id}-handle`;
  const listId = `${id}-suggestions`;
  const errorId = `${id}-error`;
  const loading = state.status === 'loading';
  const open = state.suggestions.length > 0;
  const optionId = (index: number) => `${id}-option-${index}`;

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (!controller || !open) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      controller.moveActive(event.key === 'ArrowDown' ? 1 : -1);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      controller.closeSuggestions();
    }
  };

  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void controller?.submit();
      }}
    >
      {state.accounts.length > 0 && (
        <>
          <ul aria-label="Recent accounts" className="space-y-2">
            {state.accounts.map((account) => (
              <li key={account.did} className="flex items-center rounded-xl border border-border bg-card">
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void controller?.choose(account)}
                  aria-label={`Continue as ${describeAccount(account)}`}
                  className="flex min-w-0 flex-1 items-center gap-3 rounded-l-xl px-3 py-2.5 text-left transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-progress"
                >
                  <AccountAvatar account={account} />
                  <AccountIdentity account={account} />
                  {loading && state.pending === account.handle && (
                    <Loader2 className="ml-auto h-4 w-4 shrink-0 animate-spin text-muted-foreground" aria-hidden />
                  )}
                </button>
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void controller?.forget(account.did)}
                  aria-label={`Forget @${account.handle} on this device`}
                  className="mr-1.5 grid h-10 w-10 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <X className="h-4 w-4" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
          <div className="flex items-center gap-3 text-sm text-muted-foreground" aria-hidden>
            <span className="h-px flex-1 bg-border" />
            or
            <span className="h-px flex-1 bg-border" />
          </div>
        </>
      )}

      <div className="space-y-2">
        <label htmlFor={inputId} className="text-sm font-medium text-muted-foreground">
          {LABEL}
        </label>
        <div className="relative">
          <input
            id={inputId}
            name="handle"
            type="text"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={open}
            aria-controls={listId}
            aria-activedescendant={open && state.activeIndex >= 0 ? optionId(state.activeIndex) : undefined}
            aria-invalid={state.status === 'error' || undefined}
            aria-describedby={state.error ? errorId : undefined}
            placeholder="you.bsky.social"
            // The browser's autofill list would sit on top of the suggestions.
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            inputMode="url"
            enterKeyHint="go"
            autoFocus
            readOnly={loading || !controller}
            value={state.query}
            onChange={(event) => controller?.setQuery(event.target.value)}
            onKeyDown={onKeyDown}
            onBlur={() => controller?.closeSuggestions()}
            className="w-full rounded-md border border-input bg-background px-3 py-2 text-base placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring sm:text-sm"
          />
          <ul
            id={listId}
            role="listbox"
            aria-label="Suggested accounts"
            hidden={!open}
            className="absolute inset-x-0 top-full z-50 mt-1 max-h-72 overflow-y-auto rounded-md border border-border bg-popover py-1 text-popover-foreground shadow-md"
          >
            {state.suggestions.map((suggestion, index) => (
              <li
                key={suggestion.did}
                id={optionId(index)}
                role="option"
                aria-selected={index === state.activeIndex}
                // Keep focus in the field, so choosing doesn't blur (and close) the list first.
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => controller?.setActive(index)}
                onClick={() => void controller?.choose(suggestion)}
                className={cn(
                  'flex cursor-pointer items-center gap-3 px-3 py-2',
                  index === state.activeIndex && 'bg-muted',
                )}
              >
                <AccountAvatar account={suggestion} />
                <AccountIdentity account={suggestion} />
              </li>
            ))}
          </ul>
        </div>
        {state.error && (
          <p id={errorId} role="alert" className="text-sm text-destructive">
            {errorMessage(state.error)}
          </p>
        )}
        <Button type="submit" className="w-full" disabled={loading || !controller || !state.query.trim()}>
          {loading
            ? <Loader2 className="animate-spin h-4 w-4 mr-2" />
            : <AtSign className="h-4 w-4 mr-2" />}
          Sign in
        </Button>
      </div>
    </form>
  );
}

function describeAccount(account: { handle: string; displayName?: string }): string {
  return account.displayName ? `${account.displayName} (@${account.handle})` : `@${account.handle}`;
}

function AccountAvatar({ account }: { account: HandleSuggestion | RecentAccount }) {
  return (
    <Avatar className="h-10 w-10">
      {account.avatar && <AvatarImage src={account.avatar} alt="" referrerPolicy="no-referrer" />}
      <AvatarFallback className="text-sm font-medium text-muted-foreground">
        {(account.displayName || account.handle).charAt(0).toUpperCase()}
      </AvatarFallback>
    </Avatar>
  );
}

function AccountIdentity({ account }: { account: HandleSuggestion | RecentAccount }) {
  return (
    <span className="min-w-0">
      {account.displayName && <span className="block truncate font-medium">{account.displayName}</span>}
      <span className="block truncate text-sm text-muted-foreground">@{account.handle}</span>
    </span>
  );
}

export default BlueskyLoginWidget;
