'use client';

import { useState, useCallback, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Check, Loader2, Phone } from 'lucide-react';
import { useAuthState } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';
import { describeAuthError } from '@vox-pop/web-auth/lib/auth/auth-error-messages';
import { usePhoneOtpFlow } from '@vox-pop/web-auth/components/auth/use-phone-otp-flow';
import { PhoneInput } from '@vox-pop/web-auth/components/auth/PhoneInput';
import { formatPhone } from '@vox-pop/web-auth/lib/phone-format';
import { APP_CONFIG } from '@vox-pop/bff-client/config/app';
import { OtpInput } from './OtpInput';
import { Button } from '@vox-pop/ui/components/ui/button';

type AuthGatePhase =
    | 'confirm'     // Returning user — confirm identity
    | 'dialpad'     // Enter phone number
    | 'otp'         // Enter verification code
    | 'verifying'   // Completing auth + session
    | 'ready';      // Auth complete, proceed with action

interface AuthGateProps {
    /** Called when auth is complete and the user is verified. */
    onAuthenticated: () => void;
    /**
     * No `onCancel` here: cancellation is the SHEET's concern, not the gate's.
     * `AuthGateSheet` wires Radix's `onOpenChange` (close button, backdrop, Esc)
     * straight to the context's `handlers.onCancel`. The gate used to take the
     * callback only to publish it on a `bottomDotAction` channel that nothing
     * ever rendered — see TwoDotsAuthContext's historical note.
     */
}

/**
 * AuthGate — on-site phone-OTP auth for the public prompt page.
 *
 * Rendered inside `AuthGateSheet` (a bottom sheet) when the user wants to
 * submit a reply. Handles returning users (confirm) and new users (dialpad →
 * OTP). The phases slide up/down via Framer Motion.
 *
 * The phone-OTP mechanics (dialpad input + send + verify + resend +
 * confirmation handle) are shared with `LoginWidget` via `usePhoneOtpFlow` +
 * `<PhoneInput>`; this component owns only its bottom-sheet specifics: the
 * returning-user `confirm` phase and the `onAuthenticated` callback.
 *
 * Off-domain embed auth used to happen here too (via a popup flow) — that
 * was replaced by the embed-redirect flow (see `ReplyDot` embed path +
 * `POST /api/v1/audio/upload-pending`), so this component is on-site only.
 */
export function AuthGate({
    onAuthenticated,
}: AuthGateProps) {
    // Read auth state via the port; `user` here is the canonical
    // `{ uid, phoneNumber }` (this gate only reads `user.phoneNumber`).
    const authState = useAuthState();
    const user = authState.status === 'signed-in' ? authState.user : null;

    // Shared phone-OTP state machine (dialpad input + send + verify + resend).
    const {
        countryCode,
        setCountryCode,
        phoneDigits,
        setPhoneDigits,
        isPhoneComplete,
        sentPhoneNumber,
        isProcessing,
        error: otpError,
        sendOtp,
        verifyOtp,
        // The hook has owned a cooldown-gated resend all along (and apps/web's
        // LoginWidget surfaces it); this gate just never read it, so an
        // undelivered SMS was a dead end on the last step before a captured
        // recording becomes a reply.
        resend,
        resendCooldown,
    } = usePhoneOtpFlow();

    const isReturningUser = user && !!user.phoneNumber;
    const [phase, setPhase] = useState<AuthGatePhase>(() =>
        isReturningUser ? 'confirm' : 'dialpad'
    );

    // Set once the user explicitly asks for the dialpad from the confirm
    // screen ("Use a different number"). Without it the auto-promotion below
    // would bounce them straight back to `confirm` — `isReturningUser` is still
    // true, so the effect would fire on the very next render and the button
    // would appear to do nothing.
    const [dialpadRequested, setDialpadRequested] = useState(false);

    // The `phase` initializer runs once on mount. If the gate mounts before
    // auth has settled (e.g. the `?pending=` embed handoff opens the sheet
    // immediately), `isReturningUser` starts false → initial `dialpad`. When
    // auth then resolves to a returning user, promote them to the confirm
    // screen rather than leaving them stranded on the dialpad. Only ever
    // moves dialpad → confirm (the always-correct direction for a returning
    // user); never interferes with the otp/verifying/ready phases.
    useEffect(() => {
        if (isReturningUser && phase === 'dialpad' && !dialpadRequested) {
            setPhase('confirm');
        }
    }, [isReturningUser, phase, dialpadRequested]);

    // The `confirm` phase (returning user) is separate from the OTP flow, so
    // it carries its own in-flight + error state rather than the hook's.
    const [isConfirming, setIsConfirming] = useState(false);
    const [confirmError, setConfirmError] = useState<string | null>(null);

    // No session-cookie step here.
    //
    // This used to `POST /auth/session` after every successful verify. That
    // path is in `SAME_ORIGIN_PATHS`, so it resolved to apps/public's OWN
    // origin — an Astro app with no `/api/v1/*` routes at all — and 404'd every
    // time, logging an error on the happy path. It could not have worked even
    // if the route existed: `/auth/session` exchanges a Firebase **ID token**
    // for a session cookie, and this surface's adapter holds an opaque BFF OTP
    // session instead. The reply is submitted with that bearer token, which is
    // what the `Non-fatal` comment here always relied on in practice.

    // Handle returning user confirmation
    const handleConfirm = useCallback(async () => {
        setIsConfirming(true);
        setConfirmError(null);
        try {
            setPhase('ready');
            onAuthenticated();
        } catch (submitErr) {
            console.error('Post-auth action failed:', submitErr);
            setConfirmError('Something went wrong. Please try again.');
        } finally {
            setIsConfirming(false);
        }
    }, [onAuthenticated]);

    // Handle dial pad submission — send the OTP via the shared hook.
    const handleDial = useCallback(async () => {
        const result = await sendOtp({ digits: phoneDigits });
        if (result.ok) {
            setPhase('otp');
        }
        // On failure the hook sets `otpError`, rendered below the dialpad.
    }, [sendOtp, phoneDigits]);

    // Handle OTP verification. The hook confirms the code (atomically signing
    // in / creating the account and storing the bearer session), then we
    // proceed to the caller's post-auth action.
    const handleVerifyOtp = useCallback(async (code: string) => {
        const res = await verifyOtp(code);
        if (!res.ok) return; // `otpError` is set by the hook.

        setPhase('ready');
        // onAuthenticated triggers reply submission — run in its own
        // try/catch so submission errors don't mask as a verify failure.
        try {
            onAuthenticated();
        } catch (submitErr) {
            console.error('Post-auth action failed:', submitErr);
        }
    }, [verifyOtp, onAuthenticated]);

    return (
        <div className="w-full h-full flex-grow flex flex-col items-center justify-center">
            <AnimatePresence mode="wait">
                {/* CONFIRM — Returning user with phone */}
                {phase === 'confirm' && user?.phoneNumber && (
                    <motion.div
                        key="confirm"
                        initial={{ opacity: 0, y: 8 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -8 }}
                        className="flex flex-col items-center gap-3"
                    >
                        <div className="text-xs text-ink-subtle">
                            Reply as
                        </div>
                        <div className="flex items-center gap-2 px-4 py-2 rounded-xl border border-rule/60 bg-surface-sunken">
                            <Phone className="h-3.5 w-3.5 text-ink-muted" />
                            <span className="text-sm font-medium text-ink-strong">
                                {formatPhone(user.phoneNumber)}
                            </span>
                        </div>
                        <div className="flex flex-col items-center gap-2 mt-1">
                            <motion.button
                                type="button"
                                onClick={handleConfirm}
                                disabled={isConfirming}
                                className="px-4 py-2 rounded-full bg-primary text-primary-foreground text-sm font-medium shadow-md disabled:opacity-50"
                                whileHover={{ scale: 1.02 }}
                                whileTap={{ scale: 0.98 }}
                            >
                                {isConfirming ? 'Connecting...' : "That's me"}
                            </motion.button>
                            {/* Same dead-end shape as the missing OTP resend:
                                "That's me" was the ONLY action here, so a
                                returning user on a shared device — or whose
                                number has changed — could either reply as
                                someone else or abandon the reply. */}
                            {!isConfirming && (
                                <button
                                    type="button"
                                    onClick={() => {
                                        // Latch the intent so the
                                        // returning-user auto-promotion doesn't
                                        // pull them straight back here.
                                        setDialpadRequested(true);
                                        setPhase('dialpad');
                                    }}
                                    className="text-xs text-ink-subtle hover:text-ink-strong transition-colors"
                                >
                                    Use a different number
                                </button>
                            )}
                        </div>
                        {confirmError && (
                            <p className="text-xs text-destructive">{confirmError}</p>
                        )}
                    </motion.div>
                )}

                {/* PHONE INPUT — Enter phone number */}
                {phase === 'dialpad' && (
                    <motion.div
                        key="dialpad"
                        initial={{ opacity: 0, y: 8 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -8 }}
                        className="flex flex-col gap-3 w-full"
                    >
                        <PhoneInput
                            variant="plain"
                            countryCode={countryCode}
                            onCountryChange={setCountryCode}
                            digits={phoneDigits}
                            onDigitsChange={setPhoneDigits}
                            disabled={isProcessing}
                            autoFocus
                            inputClassName="flex-1 rounded-md border border-rule bg-surface-raised text-ink-strong px-3 py-2 text-sm placeholder:text-ink-subtle focus:outline-none focus:ring-2 focus:ring-primary"
                        />
                        {otpError && (
                            <p className="text-xs text-destructive">{describeAuthError(otpError).message}</p>
                        )}
                        <Button
                            type="button"
                            className="w-full"
                            disabled={isProcessing || !isPhoneComplete}
                            onClick={() => void handleDial()}
                        >
                            {isProcessing && <Loader2 className="animate-spin h-4 w-4 mr-2" />}
                            Send code
                        </Button>
                        {/* Consent disclosure. This is the moment we collect a
                            phone number, and until now the only legal links on
                            the entire surface pointed at GOOGLE's policies —
                            our own terms weren't linked anywhere. The wording
                            is restored from the retired DialPad, which held the
                            only version of it and stopped rendering when this
                            gate moved to the shared PhoneInput. */}
                        <p className="text-2xs text-ink-subtle text-center leading-snug">
                            By verifying, you agree the creator may contact you
                            about their content, per our{' '}
                            <a
                                href={`${APP_CONFIG.MARKETING_URL}/privacy`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="underline underline-offset-2 hover:text-ink-muted"
                            >
                                Privacy Policy
                            </a>
                            {' and '}
                            <a
                                href={`${APP_CONFIG.MARKETING_URL}/terms`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="underline underline-offset-2 hover:text-ink-muted"
                            >
                                Terms
                            </a>
                            .
                        </p>
                        {/* NO reCAPTCHA notice here.
                            This used to read "Protected by reCAPTCHA" and link
                            to Google's privacy policy and terms. Both claims
                            died with #797: this surface sends its OTP through
                            the BFF (Twilio Verify) and loads no Firebase SDK,
                            no reCAPTCHA script, and no Google origin at all —
                            so the notice told users their data was going
                            somewhere it wasn't, and Google's terms are not the
                            terms that govern this step. Google requires that
                            branding *when* reCAPTCHA runs; showing it when it
                            doesn't is a misstatement, not a safe default.

                            If Turnstile is ever switched on (the BFF already
                            reads `TURNSTILE_SECRET_KEY`), the notice that
                            belongs here is Cloudflare's, not Google's. */}
                        {/* No VoIP caveat either. "VoIP numbers (e.g. Google
                            Voice) are not supported" described Firebase phone
                            auth, which this surface stopped using in #797.
                            Twilio Verify does not carry that restriction by
                            default, so the line turned away responders whose
                            numbers work fine. */}
                    </motion.div>
                )}

                {/* OTP — Enter verification code */}
                {phase === 'otp' && (
                    <motion.div
                        key="otp"
                        initial={{ opacity: 0, y: 8 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -8 }}
                    >
                        <OtpInput
                            onComplete={handleVerifyOtp}
                            isVerifying={isProcessing}
                            error={otpError ? describeAuthError(otpError).message : null}
                            phoneNumber={formatPhone(sentPhoneNumber) || undefined}
                            onResend={() => void resend()}
                            resendCooldown={resendCooldown}
                            onBack={() => {
                                setPhase('dialpad');
                            }}
                        />
                    </motion.div>
                )}

                {/* READY — Brief success before proceeding */}
                {phase === 'ready' && (
                    <motion.div
                        key="ready"
                        initial={{ opacity: 0, scale: 0.8 }}
                        animate={{ opacity: 1, scale: 1 }}
                        exit={{ opacity: 0 }}
                        className="flex flex-col items-center gap-2"
                    >
                        <div className="w-10 h-10 rounded-full bg-success/20 flex items-center justify-center">
                            <Check className="h-5 w-5 text-success" />
                        </div>
                        <span className="text-xs text-ink-muted">Connected</span>
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    );
}
