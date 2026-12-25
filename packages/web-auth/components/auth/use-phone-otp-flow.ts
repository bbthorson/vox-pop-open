'use client';

import { useCallback, useEffect, useState } from 'react';
import type { AuthError } from '@vox-pop/web-auth/ports/auth-port';
import { useAuthAdapter } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';
import { type CountryCode, getMaxDigits } from '@vox-pop/ui/components/ui/CountryCodeSelect';

/**
 * `usePhoneOtpFlow` — the phone-OTP state machine shared by `LoginWidget` and
 * the public-prompt `AuthGate` (see docs/tech-debt.md → "Login phone-OTP flow
 * duplicated"). It owns ONLY the duplicated mechanics: phone input state, the
 * send step (reCAPTCHA → `signIn`), the confirmation handle, the verify step
 * (`confirmSignIn`), the resend cooldown, the in-flight flag and a typed error.
 *
 * It deliberately owns NO navigation, session creation, profile lookup, popup
 * `postMessage` or toasts — those diverge between the two surfaces and stay in
 * the components. `sendOtp`/`verifyOtp` return discriminated results so each
 * caller drives its own step machine and post-success orchestration.
 */

interface UsePhoneOtpFlowOptions {
  defaultCountryCode?: CountryCode;
  resendCooldownSeconds?: number;
  /** Seeds the digits once on mount (e.g. LoginWidget's `?phone=` deep link). */
  initialDigits?: string;
  /**
   * Produces a bot-check token for each send, resends included (a token works
   * once). Runs while `isProcessing` is true. `undefined` sends without one.
   */
  getCaptchaToken?: () => Promise<string | undefined>;
}

type PhoneOtpSendResult = { ok: true } | { ok: false; error: AuthError };
type PhoneOtpVerifyResult =
  | { ok: true; uid: string }
  | { ok: false; error: AuthError };

interface UsePhoneOtpFlow {
  countryCode: CountryCode;
  /** Sets the country code and clears the digits (matches both call sites). */
  setCountryCode: (code: CountryCode) => void;
  phoneDigits: string;
  setPhoneDigits: (digits: string) => void;
  /** `true` once the entered digit count matches the country's expected length. */
  isPhoneComplete: boolean;
  /** Opaque confirmation handle from `signIn`, consumed by `verifyOtp`. */
  confirmationId: string | null;
  /** Full E.164 number the OTP was sent to — for "code sent to X" display. */
  sentPhoneNumber: string | null;
  isProcessing: boolean;
  /** Typed error from the last send/verify; render via `describeAuthError`. */
  error: AuthError | null;
  setError: (error: AuthError | null) => void;
  /** Seconds remaining on the resend cooldown (0 when ready to resend). */
  resendCooldown: number;
  /** Validate + send the OTP. Pass `{ digits }` to override the current input. */
  sendOtp: (opts?: { digits?: string }) => Promise<PhoneOtpSendResult>;
  /** Confirm the OTP. On success returns the signed-in uid for the caller. */
  verifyOtp: (code: string) => Promise<PhoneOtpVerifyResult>;
  /** Re-send to the already-captured number and restart the cooldown. */
  resend: () => Promise<PhoneOtpSendResult>;
  /** Clear the confirmation handle / error / cooldown (back to phone entry). */
  reset: () => void;
}

const DEFAULT_RESEND_COOLDOWN_SECONDS = 30;

export function usePhoneOtpFlow(options: UsePhoneOtpFlowOptions = {}): UsePhoneOtpFlow {
  const {
    defaultCountryCode = '+1',
    resendCooldownSeconds = DEFAULT_RESEND_COOLDOWN_SECONDS,
    initialDigits = '',
    getCaptchaToken,
  } = options;

  const authAdapter = useAuthAdapter();

  const [countryCode, setCountryCodeState] = useState<CountryCode>(defaultCountryCode);
  const [phoneDigits, setPhoneDigits] = useState(initialDigits);
  const [confirmationId, setConfirmationId] = useState<string | null>(null);
  const [sentPhoneNumber, setSentPhoneNumber] = useState<string | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [error, setError] = useState<AuthError | null>(null);
  const [resendCooldown, setResendCooldown] = useState(0);

  const setCountryCode = useCallback((code: CountryCode) => {
    setCountryCodeState(code);
    setPhoneDigits('');
  }, []);

  const isPhoneComplete = phoneDigits.length === getMaxDigits(countryCode);

  // Resend cooldown countdown (moved verbatim from LoginWidget).
  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = setTimeout(() => setResendCooldown((c) => c - 1), 1000);
    return () => clearTimeout(timer);
  }, [resendCooldown]);

  const sendOtp = useCallback(
    async (opts?: { digits?: string }): Promise<PhoneOtpSendResult> => {
      const digits = (opts?.digits ?? phoneDigits).replace(/\D/g, '');
      setError(null);

      // Validate digit count for the selected country before hitting Firebase.
      if (digits.length !== getMaxDigits(countryCode)) {
        const validationError: AuthError = { code: 'invalid-credential', which: 'phone' };
        setError(validationError);
        return { ok: false, error: validationError };
      }

      setIsProcessing(true);
      try {
        // Straight to `signIn` — no reCAPTCHA step.
        //
        // This used to acquire a verifier first, because Firebase phone auth
        // required one. Every surface now verifies through the BFF's Twilio
        // Verify endpoints, which run their own rate limiting (per IP and per
        // number) and, once it is switched on, check a Turnstile token
        // server-side. The adapter classifies whatever the backend rejects
        // into a typed AuthError.
        const fullPhoneNumber = `${countryCode}${digits}`;
        const signInResult = await authAdapter.signIn({
          method: 'phone-otp',
          phoneNumber: fullPhoneNumber,
          captchaToken: await getCaptchaToken?.(),
        });
        if (!signInResult.ok) {
          setError(signInResult.error);
          return { ok: false, error: signInResult.error };
        }
        if (signInResult.value.method !== 'phone-otp') {
          const internal: AuthError = { code: 'internal-error', cause: 'Unexpected sign-in method' };
          setError(internal);
          return { ok: false, error: internal };
        }

        setConfirmationId(signInResult.value.confirmationId);
        setSentPhoneNumber(fullPhoneNumber);
        setResendCooldown(resendCooldownSeconds);
        return { ok: true };
      } finally {
        setIsProcessing(false);
      }
    },
    [authAdapter, countryCode, phoneDigits, resendCooldownSeconds, getCaptchaToken],
  );

  const verifyOtp = useCallback(
    async (code: string): Promise<PhoneOtpVerifyResult> => {
      if (!confirmationId) {
        // No outstanding confirmation — treat as an expired/missing code.
        const expired: AuthError = { code: 'invalid-credential', which: 'code' };
        setError(expired);
        return { ok: false, error: expired };
      }
      setError(null);
      setIsProcessing(true);
      try {
        const result = await authAdapter.confirmSignIn({
          method: 'phone-otp',
          confirmationId,
          code,
        });
        if (!result.ok) {
          setError(result.error);
          return { ok: false, error: result.error };
        }
        // The adapter's auth-state listener fires before `confirmSignIn`
        // resolves, so the signed-in uid is readable synchronously here.
        const state = authAdapter.getState();
        if (state.status !== 'signed-in') {
          const sessionLost: AuthError = { code: 'session-lost' };
          setError(sessionLost);
          return { ok: false, error: sessionLost };
        }
        return { ok: true, uid: state.user.uid };
      } finally {
        setIsProcessing(false);
      }
    },
    [authAdapter, confirmationId],
  );

  const resend = useCallback((): Promise<PhoneOtpSendResult> => {
    if (sentPhoneNumber) {
      // Re-send to the number we already captured (strip the country code).
      return sendOtp({ digits: sentPhoneNumber.slice(countryCode.length) });
    }
    return sendOtp();
  }, [sendOtp, sentPhoneNumber, countryCode]);

  const reset = useCallback(() => {
    setConfirmationId(null);
    setSentPhoneNumber(null);
    setError(null);
    setResendCooldown(0);
  }, []);

  return {
    countryCode,
    setCountryCode,
    phoneDigits,
    setPhoneDigits,
    isPhoneComplete,
    confirmationId,
    sentPhoneNumber,
    isProcessing,
    error,
    setError,
    resendCooldown,
    sendOtp,
    verifyOtp,
    resend,
    reset,
  };
}
