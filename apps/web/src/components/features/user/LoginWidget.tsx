'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { motion, AnimatePresence } from 'framer-motion';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import * as z from 'zod';
import {
  db,
  doc,
  getDoc,
  setDoc,
} from '@/lib/firebase/client';

import { Button } from '../../ui/button';
import { Input } from "../../ui/input";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "../../ui/form";
import { Loader2, KeyRound, ArrowLeft, AtSign } from 'lucide-react';
import { toast } from 'sonner';
import { useAuthAdapter, useAuthState } from '../../auth/auth-adapter-scope';
import { useAuthenticatedApi } from '../../auth/use-authenticated-api';
import { describeAuthError } from '@/lib/auth/auth-error-messages';
import type { ProfileView } from 'shared/types';
import { getRedirectPath } from '@/lib/navigation';
import { APP_CONFIG } from '@/config/app';
import { type CountryCode, getMaxDigits } from '../../ui/CountryCodeSelect';
import { DialPad } from '@/components/public/DialPad';
import { api, ApiError } from '@/lib/api/client';

// Shared phase-transition props — slide-up feel between steps, matching the
// AuthGate/AuthGateSheet flow on the prompt page.
const PHASE_TRANSITION = {
  initial: { opacity: 0, y: 8 },
  animate: { opacity: 1, y: 0 },
  exit: { opacity: 0, y: -8 },
  transition: { duration: 0.22, ease: [0.4, 0, 0.2, 1] as [number, number, number, number] },
};

// Validate redirect URLs: only allow relative paths to prevent open redirects.
// Absolute URLs (even https://) are rejected because an attacker could craft
// ?redirect=https://evil.com to send users to a malicious site after login.
const isValidRedirect = (url: string | null): boolean => {
  if (!url) return false;
  // Only allow relative paths (starting with /, but not // which browsers treat as protocol-relative)
  return url.startsWith('/') && !url.startsWith('//');
};

// Validate postMessage origin against our own domain to prevent token leakage.
const getValidatedPopupOrigin = (rawOrigin: string | null): string => {
  if (!rawOrigin) return APP_CONFIG.BASE_URL;
  try {
    const allowed = new URL(APP_CONFIG.BASE_URL).hostname;
    const candidate = new URL(rawOrigin).hostname;
    // Allow exact match or subdomains (e.g., widget.voxpop.com)
    if (candidate === allowed || candidate.endsWith(`.${allowed}`)) {
      return rawOrigin;
    }
  } catch {
    // Invalid URL
  }
  return APP_CONFIG.BASE_URL;
};

// Schema for validating the OTP input.
const otpSchema = z.object({
  otp: z.string().length(6, 'Code must be 6 digits'),
});

// Default country code for phone numbers (extensible via CountryCodeSelect).
const DEFAULT_COUNTRY_CODE: CountryCode = '+1';

// Defines the possible steps in the login flow.

type LoginStep = 'enterPhone' | 'verifyOtp' | 'collectReplierInfo' | 'completed' | 'error';

const replierInfoSchema = z.object({
  displayName: z.string().min(2, "Name must be at least 2 characters").max(50, "Name is too long"),
  bio: z.string().max(160, "Question is too long").optional(),
});

/**
 * The props for the `LoginWidget` component.
 */
interface LoginWidgetProps {
  /** A callback function that is called when the user successfully logs in. */
  onLoginSuccess?: (user: ProfileView) => void;
  /** Additional CSS classes to apply to the component. */
  className?: string;
  /** A ref to the heading element to focus on mount. */
  headingRef?: React.RefObject<HTMLHeadingElement>;
}

/**
 * A component that provides a complete phone-based authentication flow.
 * It handles sending an OTP to the user's phone, verifying the OTP, and
 * creating a new user account or logging in an existing user.
 *
 * @param {LoginWidgetProps} props The props for the component.
 * @returns {React.ReactElement} The rendered component.
 */
const LoginWidget: React.FC<LoginWidgetProps> = ({
  onLoginSuccess,
  className,
  headingRef,
}) => {
  // This useEffect hook is used to set the focus on the main heading when the page loads.
  // This is an important accessibility feature that helps screen reader users understand the context of the page.
  useEffect(() => {
    headingRef?.current?.focus();
  }, [headingRef]);

  // State to track if an async operation is in progress.
  const [isLoading, setIsLoading] = useState(false);
  // The confirmation handle returned by `auth.signIn` — fed back to
  // `auth.confirmSignIn` with the OTP. (The port abstracts away Firebase's
  // ConfirmationResult; we only need the opaque id.)
  const [confirmationId, setConfirmationId] = useState<string | null>(null);
  // The current step in the login process. Phone-first: everyone starts here.
  const [currentStep, setCurrentStep] = useState<LoginStep>('enterPhone');
  // Holds any global error messages to be displayed to the user.
  const [globalError, setGlobalError] = useState<string | null>(null);
  // Stores the phone number that has been successfully sent an OTP.
  const [verifiedPhoneNumber, setVerifiedPhoneNumber] = useState<string | null>(null);
  // State to track where to redirect after successful login
  const [redirectPath, setRedirectPath] = useState<string | null>(null);
  // State to track dev login auto-sequence
  const [isDevLoginInProgress, setIsDevLoginInProgress] = useState(false);
  // Guard against duplicate redirect navigations
  const isRedirectingRef = useRef(false);
  // Country code for phone input (US-only for now, extensible later)
  const [countryCode, setCountryCode] = useState<CountryCode>(DEFAULT_COUNTRY_CODE);
  // Digits entered into the DialPad (without country code) — drives the
  // Send-code button's enabled state. Seeded from the `?phone=` deep-link.
  const [phoneDigits, setPhoneDigits] = useState('');
  // Show loading spinner while checking if user is already authenticated
  const [isCheckingAuth, setIsCheckingAuth] = useState(false);
  // Resend cooldown timer (seconds remaining)
  const [resendCooldown, setResendCooldown] = useState(0);
  // Bluesky login: whether the handle input is expanded
  const [showBlueskyInput, setShowBlueskyInput] = useState(false);
  // Bluesky login: handle value
  const [blueskyHandle, setBlueskyHandle] = useState('');
  // Bluesky login: in-flight flag
  const [isBlueskyLoading, setIsBlueskyLoading] = useState(false);

  const router = useRouter();
  const searchParams = useSearchParams();
  // Extract stable values to avoid useEffect re-runs (useSearchParams returns a new ref each render)
  const paramRedirect = searchParams.get('redirect');
  const paramPhone = searchParams.get('phone');
  const paramMode = searchParams.get('mode');
  const paramOrigin = searchParams.get('origin');
  const paramError = searchParams.get('error');
  // AuthPort surface (Phase C migration off the legacy `useAuth()` context).
  // The adapter owns reCAPTCHA (lazy, via `getRecaptchaVerifier`), so the
  // eager mount-time `RecaptchaVerifier` construction + `#recaptcha-container`
  // div this widget used to manage are gone.
  const authAdapter = useAuthAdapter();
  const authState = useAuthState();
  const user = authState.status === 'signed-in' ? authState.user : null;
  const authenticatedApi = useAuthenticatedApi();

  // Effect to handle redirection after successful login and auth state update.
  // Uses window.location.href (full page navigation) instead of router.push
  // to guarantee the fresh __session cookie is included in the request.
  // router.push does a client-side RSC fetch that can race with cookie availability,
  // especially in PWA standalone mode, causing a redirect loop.
  useEffect(() => {
    if (redirectPath && user) {
      if (isRedirectingRef.current) return;
      isRedirectingRef.current = true;
      console.log('[LoginWidget] Redirecting via window.location.href to:', redirectPath);
      window.location.href = redirectPath;
    } else if (user && !isLoading && currentStep === 'enterPhone') {
      // If the user is already logged in and lands on this page, we must ensure
      // the server-side session is valid before redirecting.
      // This prevents a redirect loop if the session cookie is missing/expired.
      if (isRedirectingRef.current) return;
      setIsCheckingAuth(true);
      const syncSessionAndRedirect = async () => {
        try {
          // 1. Attempt to refresh/create the session cookie
          await authenticatedApi.post('/auth/session');

          // 2. Check User Profile
          const userDocRef = doc(db, 'users', user.uid);
          const userDocSnap = await getDoc(userDocRef);
          if (userDocSnap.exists()) {
            const userProfile = userDocSnap.data() as ProfileView;
            // Check for handle to determine if onboarding is needed
            const returnUrl = paramRedirect;
            if (isValidRedirect(returnUrl)) {
              setRedirectPath(returnUrl);
            } else {
              setRedirectPath(getRedirectPath(userProfile));
            }
          } else {
            // New user or missing profile document
            isRedirectingRef.current = true;
            window.location.href = '/onboard';
          }
        } catch (e) {
          console.error("Error syncing session or checking profile", e);
          // If session sync fails (e.g., invalid token) or profile check fails,
          // log the user out to break the potential redirect loop.
          setIsCheckingAuth(false);
          await authAdapter.signOut();
        }
      };
      syncSessionAndRedirect();
    }
  }, [redirectPath, user, isLoading, currentStep, authAdapter, authenticatedApi, paramRedirect]);

  // Form instance for the OTP input.
  const otpForm = useForm<z.infer<typeof otpSchema>>({
    resolver: zodResolver(otpSchema),
    defaultValues: { otp: '' },
  });

  const replierInfoForm = useForm<z.infer<typeof replierInfoSchema>>({
    resolver: zodResolver(replierInfoSchema),
    defaultValues: { displayName: '', bio: '' },
  });

  const handlePhoneSubmit = useCallback(async (data: { identifier: string }): Promise<boolean> => {
    setIsLoading(true);
    setGlobalError(null);
    const input = data.identifier.replace(/\D/g, ''); // Strip formatting

    // Validate digit count for selected country
    const expectedDigits = getMaxDigits(countryCode);
    if (input.length !== expectedDigits) {
      setGlobalError(`Enter a valid ${expectedDigits}-digit phone number`);
      setIsLoading(false);
      return false;
    }

    try {
      // Acquire the reCAPTCHA verifier from the auth port (the adapter owns
      // lazy init + caching), then send the OTP through the port. The adapter
      // classifies Firebase failures (invalid phone, too-many-requests,
      // captcha misconfig) into typed AuthError codes; the shared catalog
      // renders the user-facing copy.
      const verifierResult = await authAdapter.getRecaptchaVerifier();
      if (!verifierResult.ok) {
        const message = describeAuthError(verifierResult.error).message;
        setGlobalError(message);
        toast.error(message);
        return false;
      }

      const fullPhoneNumber = `${countryCode}${input}`;
      const signInResult = await authAdapter.signIn({
        method: 'firebase-phone',
        phoneNumber: fullPhoneNumber,
        verifier: verifierResult.value,
      });
      if (!signInResult.ok) {
        const message = describeAuthError(signInResult.error).message;
        setGlobalError(message);
        toast.error(message);
        return false;
      }

      // Store the confirmation handle and move to the OTP verification step.
      if (signInResult.value.method !== 'firebase-phone') return false;
      setConfirmationId(signInResult.value.confirmationId);
      setVerifiedPhoneNumber(fullPhoneNumber);
      toast.success('Code sent!', { description: `A verification code has been sent to ${fullPhoneNumber}.` });
      setResendCooldown(30);
      setCurrentStep('verifyOtp');
      return true;
    } catch (error) {
      // The port methods return typed Results rather than throwing, so this
      // only fires on an unexpected runtime fault (network, adapter bug).
      // Surface it instead of leaving an unhandled rejection + stuck UI.
      console.error('LoginWidget: Unexpected error sending OTP:', error);
      const message = error instanceof Error ? error.message : 'Failed to send code. Please try again.';
      setGlobalError(message);
      toast.error(message);
      return false;
    } finally {
      setIsLoading(false);
    }
  }, [authAdapter, countryCode]);


  /**
   * Handles the submission of the OTP form.
   * Verifies the OTP and signs the user in.
   */
  const handleOtpSubmit = useCallback(async (data: z.infer<typeof otpSchema>) => {
    if (!confirmationId) {
      setGlobalError('Verification expired. Please re-enter your phone number.');
      setCurrentStep('enterPhone');
      return;
    }

    setIsLoading(true);
    setGlobalError(null);
    try {
      // Confirm the OTP through the port. Wrong/expired codes come back as a
      // typed AuthError (not a throw) — render the catalog copy and bail.
      const confirmResult = await authAdapter.confirmSignIn({
        method: 'firebase-phone',
        confirmationId,
        code: data.otp,
      });
      if (!confirmResult.ok) {
        const message = describeAuthError(confirmResult.error).message;
        setGlobalError(message);
        toast.error(message, { description: 'Verification failed' });
        setIsLoading(false);
        return;
      }

      // The adapter's auth-state listener fires before `confirmSignIn`
      // resolves, so the signed-in uid is readable synchronously here — the
      // same guarantee the legacy `authService.currentUser` read relied on.
      const state = authAdapter.getState();
      if (state.status !== 'signed-in') {
        throw new Error('User not found after verification.');
      }
      const uid = state.user.uid;

      // Create a session for the user on the backend (authenticatedApi handles token + retry).
      await authenticatedApi.post('/auth/session');

      toast.success('You are now logged in.', { description: 'Verification Successful!' });
      otpForm.reset();

      const userDocRef = doc(db, 'users', uid);
      const userDocSnap = await getDoc(userDocRef);
      const userData = userDocSnap.exists() ? userDocSnap.data() as ProfileView : null;

      const mode = paramMode;
      const targetOrigin = getValidatedPopupOrigin(paramOrigin);

      // If the user has a profile, log them in fully.
      if (userDocSnap.exists()) {
        if (mode === 'popup' || window.opener) {
          const token = await authenticatedApi.getToken();
          window.opener?.postMessage({
            type: 'vox-pop-auth-success',
            token,
            user: {
              uid,
              handle: userData?.handle || null
            }
          }, targetOrigin);
          window.close();
          return;
        }

        const userProfile = userDocSnap.data() as ProfileView;
        const returnUrl = paramRedirect;
        const finalRedirect = isValidRedirect(returnUrl) ? returnUrl : getRedirectPath(userProfile);

        console.log('[LoginWidget] User profile found, redirecting to:', finalRedirect);
        setCurrentStep('completed');
        onLoginSuccess?.(userProfile);
        setRedirectPath(finalRedirect!);
      } else {
        // If it's a new user, create a user document
        console.log('[LoginWidget] New user, creating profile and proceeding to replier info info');

        const newUser: Partial<ProfileView> = {
          id: uid,
          handle: "",
          // phoneNumber: removed to prevent PII leak in public user document
          createdAt: new Date(),
        };
        await setDoc(userDocRef, newUser);

        // Transition to collectReplierInfo. Reset the loading flag — unlike
        // the 'completed' path (which shows its own redirect spinner), the
        // replier-info form's "Continue" button is gated on `isLoading`, so
        // leaving it true would strand new users with a disabled button.
        setIsLoading(false);
        setCurrentStep('collectReplierInfo');
      }
    } catch (error) {
      console.error('[OTP] Error verifying OTP:', error);
      const firebaseError = error as { message?: string };
      const errorMessage = firebaseError.message || 'Invalid code or an error occurred.';
      setGlobalError(errorMessage);
      toast.error(errorMessage, { description: 'Verification failed' });
      setIsLoading(false);
    }
  }, [confirmationId, authAdapter, authenticatedApi, otpForm, onLoginSuccess, paramMode, paramOrigin, paramRedirect]);

  const handleReplierInfoSubmit = useCallback(async (data: z.infer<typeof replierInfoSchema>) => {
    setIsLoading(true);
    setGlobalError(null);
    try {
      const state = authAdapter.getState();
      if (state.status !== 'signed-in') throw new Error("Not logged in");
      const uid = state.user.uid;

      await setDoc(doc(db, 'users', uid), {
        displayName: data.displayName,
        bio: data.bio || ""
      }, { merge: true });

      const mode = paramMode;
      const targetOrigin = getValidatedPopupOrigin(paramOrigin);

      if (mode === 'popup' || window.opener) {
        const token = await authenticatedApi.getToken();
        window.opener?.postMessage({
          type: 'vox-pop-auth-success',
          token,
          user: {
            uid,
            handle: ""
          }
        }, targetOrigin);
        window.close();
        return;
      }

      setCurrentStep('completed');
      const returnUrl = paramRedirect;
      if (returnUrl && isValidRedirect(returnUrl)) {
        setRedirectPath(returnUrl);
      } else {
        setRedirectPath('/dashboard');
      }
    } catch (error) {
      console.error('[ReplierInfo] Error saving info:', error);
      toast.error('Failed to save profile information.');
      // Proceed anyway, they are logged in
      setCurrentStep('completed');
      const returnUrl = paramRedirect;
      if (returnUrl && isValidRedirect(returnUrl)) {
        setRedirectPath(returnUrl);
      } else {
        setRedirectPath('/dashboard');
      }
    } finally {
      setIsLoading(false);
    }
  }, [authAdapter, authenticatedApi, paramMode, paramOrigin, paramRedirect]);

  // Show errors returned from the AT Proto callback (e.g. OAuth cancelled)
  useEffect(() => {
    if (paramError) {
      const messages: Record<string, string> = {
        atproto_token_missing: 'Bluesky sign-in timed out. Please try again.',
        atproto_signin_failed: 'Bluesky sign-in failed. Please try again.',
      };
      setGlobalError(messages[paramError] ?? 'Sign-in error. Please try again.');
    }
  }, [paramError]);

  // Check for a `?phone=` query param and prefill the dialpad. The DialPad
  // reads `initialDigits` once on mount; setting `phoneDigits` state also
  // ensures the submit button enables if the param is already complete.
  useEffect(() => {
    const phone = paramPhone;
    if (phone) {
      setCurrentStep('enterPhone');
      const digits = phone.replace(/\D/g, '').slice(0, getMaxDigits(countryCode));
      setPhoneDigits(digits);
    }
  }, [paramPhone, countryCode]);

  // Effect to handle dev login auto-sequence
  useEffect(() => {
    if (isDevLoginInProgress && currentStep === 'verifyOtp') {
      const testOtp = '123456';
      otpForm.setValue('otp', testOtp);
      handleOtpSubmit({ otp: testOtp });
      setIsDevLoginInProgress(false);
    }
  }, [isDevLoginInProgress, currentStep, otpForm, handleOtpSubmit]);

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
      // Redirect to PDS — leaves this app; the callback returns to /complete-atproto-login
      if (result.value.method !== 'did-oauth') return;
      window.location.href = result.value.redirectUrl;
    } catch {
      setGlobalError('Could not start Bluesky sign-in. Please try again.');
    } finally {
      setIsBlueskyLoading(false);
    }
  }, [authAdapter, blueskyHandle]);

  /**
   * Handles the development login flow.
   * Calls the dev-login endpoint which bypasses Firebase client auth.
   * Only works when Firebase emulators are running.
   */
  const handleDevLogin = async () => {
    if (process.env.NODE_ENV !== 'development') return;

    setIsLoading(true);
    setGlobalError(null);

    try {
      const data = await api.internal.post<{ status: string; customToken?: string; user?: { uid: string; handle: string } }>('/auth/dev-login');
      toast.success('Dev login successful!');
      console.log('[LoginWidget] Dev login success:', data);

      // Redirect to dashboard
      router.push('/dashboard');
    } catch (error) {
      console.error('[LoginWidget] Dev login error:', error);
      if (error instanceof ApiError && error.status === 404) {
        setGlobalError('Dev login requires Firebase emulators. Run: npm run dev:emulators');
        toast.error('Emulators not running');
      } else {
        setGlobalError('Dev login failed. Are emulators running?');
        toast.error('Dev login failed');
      }
    } finally {
      setIsLoading(false);
    }
  };

  // Resend cooldown countdown
  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = setTimeout(() => setResendCooldown((c) => c - 1), 1000);
    return () => clearTimeout(timer);
  }, [resendCooldown]);

  // Step progress indicator
  const stepProgress = (() => {
    switch (currentStep) {
      case 'enterPhone': return 1;
      case 'verifyOtp': return 2;
      case 'collectReplierInfo': return 3;
      case 'completed': return 4;
      default: return 0;
    }
  })();
  const totalSteps = 3;

  return (
    <div className={`w-full ${className || ''}`}>
      {/* reCAPTCHA is owned by the auth adapter (lazy, via
          `getRecaptchaVerifier`) — no widget container to render here. */}

      {/* Loading state while checking existing auth */}
      {isCheckingAuth && (
        <div className="flex flex-col items-center justify-center py-8 space-y-4">
          <Loader2 className="h-12 w-12 animate-spin text-primary" />
          <p className="text-muted-foreground">Checking your session...</p>
        </div>
      )}

      {/* Step progress dots (hidden for email flow which has fewer steps) */}
      {!isCheckingAuth && currentStep !== 'completed' && currentStep !== 'error' && (
        <div className="flex items-center justify-center gap-2 mb-6" role="progressbar" aria-valuenow={stepProgress} aria-valuemin={0} aria-valuemax={totalSteps} aria-label="Login progress">
          {Array.from({ length: totalSteps }, (_, i) => (
            <div
              key={i}
              className={`h-1.5 rounded-full transition-all duration-300 ${
                i < stepProgress ? 'w-6 bg-primary' : i === stepProgress ? 'w-6 bg-primary/50' : 'w-3 bg-border'
              }`}
            />
          ))}
        </div>
      )}

      {/* Phases swap with a shared slide-up transition. No `mode="wait"`
          because tests (and users with reduced-motion) need the next phase
          to mount immediately rather than wait for an exit animation. */}
      <AnimatePresence>
        {/* Step 1a: Phone Entry — DialPad-driven */}
        {currentStep === 'enterPhone' && !isCheckingAuth && (
          <motion.div key="enterPhone" {...PHASE_TRANSITION} className="space-y-6">
            <DialPad
              error={globalError}
              countryCode={countryCode}
              onCountryCodeChange={setCountryCode}
              onDigitsChange={(digits) => setPhoneDigits(digits)}
              initialDigits={phoneDigits}
            />
            <div className="space-y-2">
              <Button
                type="button"
                disabled={isLoading || phoneDigits.length !== getMaxDigits(countryCode)}
                className="w-full"
                onClick={() => {
                  if (phoneDigits.length !== getMaxDigits(countryCode)) return;
                  void handlePhoneSubmit({ identifier: phoneDigits });
                }}
              >
                {isLoading ? <Loader2 className="animate-spin h-5 w-5" /> : 'Send code'}
              </Button>

              <div className="flex items-center gap-2 my-1">
                <div className="flex-1 h-px bg-border" />
                <span className="text-xs text-muted-foreground">or</span>
                <div className="flex-1 h-px bg-border" />
              </div>

              {!showBlueskyInput ? (
                <Button
                  type="button"
                  variant="outline"
                  className="w-full"
                  disabled={isLoading}
                  onClick={() => setShowBlueskyInput(true)}
                >
                  <AtSign className="h-4 w-4 mr-2" />
                  Sign in with Bluesky
                </Button>
              ) : (
                <div className="space-y-2">
                  <div className="flex gap-2">
                    <input
                      type="text"
                      placeholder="you.bsky.social"
                      value={blueskyHandle}
                      onChange={(e) => setBlueskyHandle(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter') void handleBlueskySignIn(); }}
                      className="flex-1 rounded-md border border-input bg-background px-3 py-2 text-sm placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                      aria-label="Bluesky handle"
                      autoFocus
                    />
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => { setShowBlueskyInput(false); setBlueskyHandle(''); }}
                    >
                      <ArrowLeft className="h-4 w-4" />
                    </Button>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    className="w-full"
                    disabled={isBlueskyLoading || !blueskyHandle.trim()}
                    onClick={() => void handleBlueskySignIn()}
                  >
                    {isBlueskyLoading
                      ? <Loader2 className="animate-spin h-4 w-4 mr-2" />
                      : <AtSign className="h-4 w-4 mr-2" />}
                    Continue with Bluesky
                  </Button>
                </div>
              )}
            </div>
            {process.env.NODE_ENV === 'development' && (
              <Button
                type="button"
                variant="secondary"
                disabled={isLoading}
                className="w-full mt-2"
                onClick={handleDevLogin}
              >
                Dev Login (555-555-5555)
              </Button>
            )}
            <p className="text-[10px] text-muted-foreground text-center">
              Protected by reCAPTCHA{' '}
              <a href="https://policies.google.com/privacy" target="_blank" rel="noopener noreferrer" className="underline">Privacy</a>
              {' · '}
              <a href="https://policies.google.com/terms" target="_blank" rel="noopener noreferrer" className="underline">Terms</a>
            </p>
          </motion.div>
        )}

      </AnimatePresence>

      {currentStep === 'enterPhone' && globalError && (
        <p className="text-sm text-destructive text-center mt-4">{globalError}</p>
      )}

      {/* Step 2: OTP verification form */}
      {currentStep === 'verifyOtp' && (
        <motion.div key="verifyOtp" {...PHASE_TRANSITION}>
        <Form {...otpForm}>
          <form onSubmit={otpForm.handleSubmit(handleOtpSubmit)} className="space-y-4">
            <p className="text-center text-sm text-muted-foreground">
              Enter the code sent to {verifiedPhoneNumber}
            </p>
            <FormField
              control={otpForm.control}
              name="otp"
              render={({ field }) => (
                <FormItem>
                  <FormLabel htmlFor="otp">Verification Code</FormLabel>
                  <FormControl>
                    <div className="relative">
                      <KeyRound className="absolute left-3 top-1/2 -translate-y-1/2 h-5 w-5 text-muted-foreground" />
                      <Input
                        id="otp"
                        placeholder="123456"
                        {...field}
                        className="pl-10 text-center tracking-widest"
                        maxLength={6}
                        autoComplete="one-time-code"
                        inputMode="numeric"
                        pattern="[0-9]*"
                      />
                    </div>
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            {globalError && <p className="text-sm text-destructive text-center">{globalError}</p>}
            <div className="flex gap-2">
              <Button type="button" variant="outline" onClick={() => setCurrentStep('enterPhone')} className="w-full">
                <ArrowLeft className="h-4 w-4 mr-2" /> Back
              </Button>
              <Button type="submit" disabled={isLoading} className="w-full">
                {isLoading ? <Loader2 className="animate-spin h-5 w-5" /> : 'Verify'}
              </Button>
            </div>
            <button
              type="button"
              disabled={resendCooldown > 0 || isLoading}
              className="w-full text-sm text-muted-foreground hover:text-foreground transition-colors py-2 disabled:opacity-50 disabled:cursor-not-allowed"
              onClick={() => {
                if (verifiedPhoneNumber) {
                  const digits = verifiedPhoneNumber.replace(/^\+\d+/, '');
                  handlePhoneSubmit({ identifier: digits });
                }
              }}
            >
              {resendCooldown > 0 ? `Resend code in ${resendCooldown}s` : 'Resend code'}
            </button>
          </form>
        </Form>
        </motion.div>
      )}

      {/* Step 2.5: Replier Info Collection */}
      {currentStep === 'collectReplierInfo' && (
        <motion.div key="collectReplierInfo" {...PHASE_TRANSITION}>
        <Form {...replierInfoForm}>
          <form onSubmit={replierInfoForm.handleSubmit(handleReplierInfoSubmit)} className="space-y-4">
            <div className="text-center mb-6">
              <h3 className="text-xl font-semibold">What should we call you?</h3>
              <p className="text-sm text-muted-foreground mt-1">
                Share your name so the creator knows who&apos;s replying.
              </p>
            </div>
            <FormField
              control={replierInfoForm.control}
              name="displayName"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Your Name</FormLabel>
                  <FormControl>
                    <Input placeholder="Jane Doe" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={replierInfoForm.control}
              name="bio"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Have a question or feedback? (Optional)</FormLabel>
                  <FormControl>
                    <Input placeholder="I love the show!" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <div className="flex gap-2 pt-2">
              <Button type="button" variant="ghost" onClick={() => handleReplierInfoSubmit({ displayName: 'Anonymous', bio: '' })} className="w-full text-muted-foreground" title="You'll appear as Anonymous">
                Skip
              </Button>
              <Button type="submit" disabled={isLoading} className="w-full">
                {isLoading ? <Loader2 className="animate-spin h-5 w-5" /> : 'Continue'}
              </Button>
            </div>
            <p className="text-[11px] text-muted-foreground text-center">
              Skipping will show you as &quot;Anonymous&quot;
            </p>
          </form>
        </Form>
        </motion.div>
      )}

      {/* Error fallback */}
      {currentStep === 'error' && (
        <motion.div key="error" {...PHASE_TRANSITION} className="flex flex-col items-center justify-center py-8 space-y-4 text-center">
          <p className="text-destructive font-medium">{globalError || 'Something went wrong.'}</p>
          <Button
            variant="outline"
            onClick={() => {
              setGlobalError(null);
              setCurrentStep('enterPhone');
            }}
          >
            Try again
          </Button>
        </motion.div>
      )}

      {/* Step 3: Completed / Loading state */}
      {currentStep === 'completed' && (
        <motion.div key="completed" {...PHASE_TRANSITION} className="flex flex-col items-center justify-center py-8 space-y-4">
          <Loader2 className="h-12 w-12 animate-spin text-primary" />
          <p className="text-muted-foreground">Redirecting...</p>
        </motion.div>
      )}
    </div>
  );
};

export default LoginWidget;
