'use client';

import React, { useState, useRef, useCallback, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Check, Phone } from 'lucide-react';
import { useAuth } from '@/components/auth/FirebaseAuthProvider';
import { type ConfirmationResult } from '@/lib/firebase/client';
import { initRecaptchaVerifier } from '@/lib/auth/recaptcha-init';
import { describeAuthError } from '@/lib/auth/auth-error-messages';
import { useTwoDotsAuth } from './TwoDotsAuthContext';
import { DialPad } from './DialPad';
import { OtpInput } from './OtpInput';
import type { CountryCode } from '@/components/ui/CountryCodeSelect';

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
    const { user, auth: firebaseAuth, authService, authenticatedApi } = useAuth();
    const { setBottomDotAction, recaptchaRef, setRecaptchaReady } = useTwoDotsAuth();

    const isReturningUser = user && !!user.phoneNumber;
    const [phase, setPhase] = useState<AuthGatePhase>(() =>
        isReturningUser ? 'confirm' : 'dialpad'
    );

    const [error, setError] = useState<string | null>(null);
    const [phoneNumber, setPhoneNumber] = useState<string | null>(null);
    const [isProcessing, setIsProcessing] = useState(false);
    const [selectedCountryCode, setSelectedCountryCode] = useState<CountryCode>('+1');

    const confirmationRef = useRef<ConfirmationResult | null>(null);
    const pendingDialRef = useRef<string | null>(null);

    // reCAPTCHA verifier is pre-initialized by EditorialPublicPrompt and shared
    // via context so the Google script is ready before the sheet opens.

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

        if (!authService) {
            // Auth subsystem hasn't settled yet — pull the canonical copy
            // from the shared catalog rather than an inline string.
            setError(describeAuthError({ code: 'hydrating' }).message);
            setIsProcessing(false);
            return;
        }

        // Lazy reCAPTCHA initialization. The preload in
        // `EditorialPublicPrompt` usually has the verifier ready by the
        // time the user clicks Send — but fast users (or users arriving
        // via the embed-redirect handoff, which opens this sheet on mount)
        // can hit this branch with `recaptchaRef.current === null`.
        // Initialize on-demand against the same `recaptcha-preload` div
        // the preload uses; if the preload eventually resolves we'll just
        // throw away its result via the cleanup. See Bug 1 in
        // `specs/drafts/post-roadmap-followups.md`.
        if (!recaptchaRef.current) {
            if (!firebaseAuth) {
                setError('Verification service is initializing. Please try again in a moment.');
                setIsProcessing(false);
                return;
            }
            try {
                const verifier = await initRecaptchaVerifier(firebaseAuth);
                recaptchaRef.current = verifier;
                setRecaptchaReady(true);
            } catch (err) {
                console.error('Lazy reCAPTCHA init failed:', err);
                const msg = (err as { message?: string })?.message ?? '';
                if (msg.includes('Invalid domain') || msg.includes('invalid-site-key')) {
                    setError('Phone verification is not configured for this domain. Please contact the site owner.');
                } else {
                    setError('Could not start verification. Please refresh and try again.');
                }
                setIsProcessing(false);
                return;
            }
        }

        try {
            const result = await authService.signInWithPhoneNumber(
                fullNumber,
                recaptchaRef.current,
            );
            confirmationRef.current = result;
            setPhase('otp');
        } catch (err: unknown) {
            const code = (err as { code?: string })?.code;
            const msg = (err as { message?: string })?.message ?? '';
            if (code === 'auth/invalid-phone-number') {
                setError('Invalid phone number. Please check and try again.');
            } else if (code === 'auth/too-many-requests') {
                setError('Too many attempts. Please wait and try again.');
            } else if (msg.includes('Invalid domain for site key') || msg.includes('invalid-site-key')) {
                setError('Phone verification is not configured for this domain. Please contact the site owner.');
            } else {
                setError('Could not send verification code. Please try again.');
            }
            console.error('Phone auth error:', err);
        } finally {
            setIsProcessing(false);
        }
    }, [authService, firebaseAuth, recaptchaRef, setRecaptchaReady]);

    // Track dial pad digit changes — only update context when mode transitions
    const currentModeRef = useRef<'cancel' | 'dial'>('cancel');
    const handleDialRef = useRef(handleDial);
    handleDialRef.current = handleDial;

    const selectedCountryCodeRef = useRef(selectedCountryCode);
    selectedCountryCodeRef.current = selectedCountryCode;

    const handleDigitsChange = useCallback((_digits: string, isComplete: boolean) => {
        if (isComplete) {
            pendingDialRef.current = `${selectedCountryCodeRef.current}${_digits}`;
            if (currentModeRef.current !== 'dial') {
                currentModeRef.current = 'dial';
                setBottomDotAction({
                    mode: 'dial',
                    onTrigger: () => {
                        if (pendingDialRef.current) handleDialRef.current(pendingDialRef.current);
                    },
                });
            }
        } else {
            pendingDialRef.current = null;
            if (currentModeRef.current !== 'cancel') {
                currentModeRef.current = 'cancel';
                setBottomDotAction({ mode: 'cancel', onTrigger: onCancel });
            }
        }
    }, [setBottomDotAction, onCancel]);

    // Set bottom dot action on phase transitions (not dialpad — digits handler owns that)
    useEffect(() => {
        if (phase !== 'dialpad') {
            currentModeRef.current = 'cancel';
            setBottomDotAction({ mode: 'cancel', onTrigger: onCancel });
        }
    }, [phase, setBottomDotAction, onCancel]);

    // Handle OTP verification.
    // Uses confirmationResult.confirm(code) which atomically handles both
    // new phone numbers (creates account) and existing ones (signs in).
    const handleVerifyOtp = useCallback(async (code: string) => {
        if (!confirmationRef.current) return;
        setError(null);
        setIsProcessing(true);

        try {
            await confirmationRef.current.confirm(code);

            // Create session cookie from the now-authenticated user
            await createSession();

            setPhase('ready');
            // onAuthenticated triggers reply submission — run outside this
            // try/catch so submission errors don't mask as "Verification failed"
            try {
                onAuthenticated();
            } catch (submitErr) {
                console.error('Post-auth action failed:', submitErr);
            }
        } catch (err: unknown) {
            const message = (err as { code?: string })?.code;
            if (message === 'auth/invalid-verification-code') {
                setError('Invalid code. Please try again.');
            } else if (message === 'auth/code-expired') {
                setError('Code expired. Please request a new one.');
            } else {
                setError('Verification failed. Please try again.');
            }
            console.error('OTP verification error:', err);
        } finally {
            setIsProcessing(false);
        }
    }, [createSession, onAuthenticated]);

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
                        <div className="text-xs text-muted-foreground">
                            Reply as
                        </div>
                        <div className="flex items-center gap-2 px-4 py-2 rounded-xl border border-border bg-card/50">
                            <Phone className="h-3.5 w-3.5 text-muted-foreground" />
                            <span className="text-sm font-medium">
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

                {/* DIAL PAD — Enter phone number */}
                {phase === 'dialpad' && (
                    <motion.div
                        key="dialpad"
                        initial={{ opacity: 0, y: 8 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -8 }}
                        className="flex flex-col items-center w-full h-full"
                    >
                        <DialPad
                            error={error}
                            countryCode={selectedCountryCode}
                            onCountryCodeChange={setSelectedCountryCode}
                            onDigitsChange={handleDigitsChange}
                        />
                        <p className="text-[10px] text-muted-foreground mt-2">
                            Protected by reCAPTCHA{' '}
                            <a href="https://policies.google.com/privacy" target="_blank" rel="noopener noreferrer" className="underline">Privacy</a>
                            {' · '}
                            <a href="https://policies.google.com/terms" target="_blank" rel="noopener noreferrer" className="underline">Terms</a>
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
                        <span className="text-xs text-muted-foreground">Connected</span>
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    );
}
