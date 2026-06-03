'use client';

import React, { useState, useRef, useCallback, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Check, Loader2, Phone } from 'lucide-react';
import { useAuthAdapter, useAuthState } from '@/components/auth/auth-adapter-scope';
import { useAuthenticatedApi } from '@/components/auth/use-authenticated-api';
import { describeAuthError } from '@/lib/auth/auth-error-messages';
import { useTwoDotsAuth } from './TwoDotsAuthContext';
import { OtpInput } from './OtpInput';
import { Button } from '@/components/ui/button';
import CountryCodeSelect, { type CountryCode, getMaxDigits } from '@/components/ui/CountryCodeSelect';

type AuthGatePhase =
    | 'confirm'     // Returning user — confirm identity
    | 'dialpad'     // Enter phone number
    | 'otp'         // Enter verification code
    | 'verifying'   // Completing auth + session
    | 'ready';      // Auth complete, proceed with action

interface AuthGateProps {
    /** Called when auth is complete and the user is verified. */
    onAuthenticated: () => void;
    /** Called when user wants to cancel auth and go back. */
    onCancel: () => void;
}

/**
 * AuthGate — on-site phone-OTP auth for the public prompt page.
 *
 * Rendered inside `AuthGateSheet` (a bottom sheet) when the user wants to
 * submit a reply. Handles returning users (confirm), new users (dialpad →
 * OTP), and session creation. The phases slide up/down via Framer Motion.
 *
 * Off-domain embed auth used to happen here too (via a popup flow) — that
 * was replaced by the embed-redirect flow (see `ReplyDot` embed path +
 * `POST /api/v1/audio/upload-pending`), so this component is on-site only.
 */
export function AuthGate({
    onAuthenticated,
    onCancel,
}: AuthGateProps) {
    const { setBottomDotAction } = useTwoDotsAuth();
    // The auth port for this subtree — the Firebase adapter on the prompt
    // route (injected by AuthenticatedProviders). reCAPTCHA + phone sign-in
    // now go through it; the adapter owns lazy reCAPTCHA init + caching.
    const auth = useAuthAdapter();
    const authenticatedApi = useAuthenticatedApi();
    // Read auth state via the port; `user` here is the canonical
    // `{ uid, phoneNumber }` (this gate only reads `user.phoneNumber`).
    const authState = useAuthState();
    const user = authState.status === 'signed-in' ? authState.user : null;

    const isReturningUser = user && !!user.phoneNumber;
    const [phase, setPhase] = useState<AuthGatePhase>(() =>
        isReturningUser ? 'confirm' : 'dialpad'
    );

    // The `phase` initializer runs once on mount. If the gate mounts before
    // auth has settled (e.g. the `?pending=` embed handoff opens the sheet
    // immediately), `isReturningUser` starts false → initial `dialpad`. When
    // auth then resolves to a returning user, promote them to the confirm
    // screen rather than leaving them stranded on the dialpad. Only ever
    // moves dialpad → confirm (the always-correct direction for a returning
    // user); never interferes with the otp/verifying/ready phases.
    useEffect(() => {
        if (isReturningUser && phase === 'dialpad') {
            setPhase('confirm');
        }
    }, [isReturningUser, phase]);

    const [error, setError] = useState<string | null>(null);
    const [phoneNumber, setPhoneNumber] = useState<string | null>(null);
    const [isProcessing, setIsProcessing] = useState(false);
    const [selectedCountryCode, setSelectedCountryCode] = useState<CountryCode>('+1');
    const [phoneDigits, setPhoneDigits] = useState('');

    const confirmationRef = useRef<string | null>(null);

    // Create session cookie after successful auth.
    // authenticatedApi uses authService.currentUser internally, so it always
    // gets the live user — not stale React state.
    const createSession = useCallback(async () => {
        try {
            await authenticatedApi.post('/auth/session');
        } catch (err) {
            console.error('Session creation failed:', err);
            // Non-fatal — the reply can still be submitted with Bearer token
        }
    }, [authenticatedApi]);

    // Handle returning user confirmation
    const handleConfirm = useCallback(async () => {
        setIsProcessing(true);
        try {
            await createSession();
            setPhase('ready');
            try {
                onAuthenticated();
            } catch (submitErr) {
                console.error('Post-auth action failed:', submitErr);
            }
        } catch {
            setError('Something went wrong. Please try again.');
        } finally {
            setIsProcessing(false);
        }
    }, [createSession, onAuthenticated]);

    // Handle dial pad submission
    const handleDial = useCallback(async (fullNumber: string) => {
        setError(null);
        setIsProcessing(true);
        setPhoneNumber(fullNumber);

        try {
            // Acquire the reCAPTCHA verifier from the auth port. The adapter
            // owns lazy init + caching (idempotent), so there's no preload
            // race — this works even when the sheet opens immediately on a
            // `?pending=` embed handoff (Bug 1). Misconfiguration surfaces as
            // a typed AuthError, not an opaque DOM error.
            const verifierResult = await auth.getRecaptchaVerifier();
            if (!verifierResult.ok) {
                setError(describeAuthError(verifierResult.error).message);
                return;
            }

            // Send the OTP via the port. The adapter classifies Firebase
            // errors (invalid phone, too-many-requests, captcha misconfig)
            // into typed AuthError codes; the shared catalog renders the copy.
            const signInResult = await auth.signIn({
                method: 'firebase-phone',
                phoneNumber: fullNumber,
                verifier: verifierResult.value,
            });
            if (!signInResult.ok) {
                setError(describeAuthError(signInResult.error).message);
                return;
            }

            if (signInResult.value.method !== 'firebase-phone') return;
            confirmationRef.current = signInResult.value.confirmationId;
            setPhase('otp');
        } finally {
            setIsProcessing(false);
        }
    }, [auth]);

    // Keep the bottom dot in cancel mode across all phases
    useEffect(() => {
        setBottomDotAction({ mode: 'cancel', onTrigger: onCancel });
    }, [phase, setBottomDotAction, onCancel]);

    // Handle OTP verification.
    // Uses confirmationResult.confirm(code) which atomically handles both
    // new phone numbers (creates account) and existing ones (signs in).
    const handleVerifyOtp = useCallback(async (code: string) => {
        // Capture the handle in a local: a single stable read, immune to the
        // ref changing across the await below.
        const confirmationId = confirmationRef.current;
        if (!confirmationId) return;
        setError(null);
        setIsProcessing(true);

        try {
            const result = await auth.confirmSignIn({
                method: 'firebase-phone',
                confirmationId,
                code,
            });
            if (!result.ok) {
                // Wrong/expired OTP etc. — typed by the adapter, copy from
                // the shared catalog.
                setError(describeAuthError(result.error).message);
                return;
            }

            // Create session cookie from the now-authenticated user
            await createSession();

            setPhase('ready');
            // onAuthenticated triggers reply submission — run in its own
            // try/catch so submission errors don't mask as a verify failure.
            try {
                onAuthenticated();
            } catch (submitErr) {
                console.error('Post-auth action failed:', submitErr);
            }
        } finally {
            setIsProcessing(false);
        }
    }, [auth, createSession, onAuthenticated]);

    // Format raw digits for display — US formatting only for +1.
    const formatPhoneDisplay = (digits: string, countryCode: string): string => {
        if (countryCode !== '+1') return digits;
        if (digits.length === 0) return '';
        if (digits.length <= 3) return `(${digits}`;
        if (digits.length <= 6) return `(${digits.slice(0, 3)}) ${digits.slice(3)}`;
        return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
    };

    // Format phone for display: +15558675309 → (555) 867-5309
    const formatPhone = (phone: string | null): string => {
        if (!phone) return '';
        const digits = phone.replace(/\D/g, '');
        const local = digits.length > 10 ? digits.slice(-10) : digits;
        if (local.length !== 10) return phone;
        return `(${local.slice(0, 3)}) ${local.slice(3, 6)}-${local.slice(6)}`;
    };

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
                        <div className="flex items-center gap-3 mt-1">
                            <motion.button
                                type="button"
                                onClick={handleConfirm}
                                disabled={isProcessing}
                                className="px-4 py-2 rounded-full bg-primary text-primary-foreground text-sm font-medium shadow-md disabled:opacity-50"
                                whileHover={{ scale: 1.02 }}
                                whileTap={{ scale: 0.98 }}
                            >
                                {isProcessing ? 'Connecting...' : "That's me"}
                            </motion.button>
                        </div>
                        {error && (
                            <p className="text-xs text-destructive">{error}</p>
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
                        <div className="flex items-center gap-2">
                            <CountryCodeSelect
                                value={selectedCountryCode}
                                onChange={(code) => {
                                    setSelectedCountryCode(code);
                                    setPhoneDigits('');
                                }}
                            />
                            <input
                                type="tel"
                                placeholder={selectedCountryCode === '+1' ? '(555) 867-5309' : 'Phone number'}
                                value={formatPhoneDisplay(phoneDigits, selectedCountryCode)}
                                onChange={(e) => {
                                    const raw = e.target.value.replace(/\D/g, '').slice(0, getMaxDigits(selectedCountryCode));
                                    setPhoneDigits(raw);
                                }}
                                autoComplete="tel-national"
                                inputMode="numeric"
                                autoFocus
                                className="flex-1 rounded-md border border-rule bg-surface-raised text-ink-strong px-3 py-2 text-sm placeholder:text-ink-subtle focus:outline-none focus:ring-2 focus:ring-primary"
                            />
                        </div>
                        {error && (
                            <p className="text-xs text-destructive">{error}</p>
                        )}
                        <Button
                            type="button"
                            className="w-full"
                            disabled={isProcessing || phoneDigits.length !== getMaxDigits(selectedCountryCode)}
                            onClick={() => void handleDial(`${selectedCountryCode}${phoneDigits}`)}
                        >
                            {isProcessing && <Loader2 className="animate-spin h-4 w-4 mr-2" />}
                            Send code
                        </Button>
                        <p className="text-[11px] text-ink-subtle text-center">
                            Protected by reCAPTCHA{' '}
                            <a href="https://policies.google.com/privacy" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">Privacy</a>
                            {' · '}
                            <a href="https://policies.google.com/terms" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">Terms</a>
                        </p>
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
                            error={error}
                            phoneNumber={phoneNumber ? formatPhone(phoneNumber) : undefined}
                            onBack={() => {
                                setPhase('dialpad');
                                setError(null);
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
