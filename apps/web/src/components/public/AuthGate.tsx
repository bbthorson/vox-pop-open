'use client';

import React, { useState, useRef, useCallback, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Check, Phone, ExternalLink, Loader2 } from 'lucide-react';
import { useAuth } from '@/components/auth/FirebaseAuthProvider';
import { type ConfirmationResult } from '@/lib/firebase/client';
import { APP_CONFIG } from '@/config/app';
import { TIMING } from '@/config/timing';
import { useTwoDotsAuth } from './TwoDotsAuthContext';
import { DialPad } from './DialPad';
import { OtpInput } from './OtpInput';
import type { CountryCode } from '@/components/ui/CountryCodeSelect';

type AuthGatePhase =
    | 'confirm'     // Returning user — confirm identity
    | 'dialpad'     // Enter phone number
    | 'otp'         // Enter verification code
    | 'verifying'   // Completing auth + session
    | 'ready'       // Auth complete, proceed with action
    | 'popup-prompt'   // Embed: show "Sign in" button
    | 'popup-waiting'; // Embed: waiting for popup auth to complete

interface AuthGateProps {
    /** Called when auth is complete and the user is verified. Receives the token in embed flow. */
    onAuthenticated: (token?: string) => void;
    /** Called when user wants to cancel auth and go back */
    onCancel: () => void;
    /** Whether this is running inside an off-site embed */
    isEmbed?: boolean;
}

/**
 * AuthGate — Authentication flow for the two-dots layout.
 *
 * On-site: Inline dial pad + OTP in the connection area.
 * Embed: Opens a popup to voxpop.com/login for auth, receives
 * token back via postMessage. This avoids third-party cookie
 * and reCAPTCHA issues in cross-origin iframes.
 */
export function AuthGate({
    onAuthenticated,
    onCancel,
    isEmbed = false,
}: AuthGateProps) {
    const { user, authService, authenticatedApi } = useAuth();
    const { setBearerToken, setBottomDotAction, recaptchaRef } = useTwoDotsAuth();

    // Determine initial phase based on auth state and embed mode
    const isReturningUser = user && !!user.phoneNumber;
    const [phase, setPhase] = useState<AuthGatePhase>(() => {
        if (isEmbed) return 'popup-prompt';
        return isReturningUser ? 'confirm' : 'dialpad';
    });

    const [error, setError] = useState<string | null>(null);
    const [phoneNumber, setPhoneNumber] = useState<string | null>(null);
    const [isProcessing, setIsProcessing] = useState(false);
    const [selectedCountryCode, setSelectedCountryCode] = useState<CountryCode>('+1');

    const confirmationRef = useRef<ConfirmationResult | null>(null);
    const popupRef = useRef<Window | null>(null);
    const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
    const pendingDialRef = useRef<string | null>(null);

    // reCAPTCHA verifier is pre-initialized by TwoDotsLayout and shared via context.
    // This ensures the Google reCAPTCHA script loads while the user is recording,
    // not when they reach the auth gate.

    // Listen for postMessage from popup (embed flow)
    useEffect(() => {
        if (!isEmbed) return;

        const expectedOrigin = new URL(APP_CONFIG.BASE_URL).origin;

        const handleMessage = (event: MessageEvent) => {
            // Validate origin — only accept from our own domain
            if (event.origin !== expectedOrigin) return;

            const data = event.data;
            if (data?.type !== 'vox-pop-auth-success') return;
            if (typeof data.token !== 'string' || !data.token) return;

            // Store the Bearer token in context
            setBearerToken(data.token);

            // Clean up popup
            if (popupRef.current && !popupRef.current.closed) {
                popupRef.current.close();
            }
            popupRef.current = null;
            if (pollRef.current) {
                clearInterval(pollRef.current);
                pollRef.current = null;
            }

            setPhase('ready');
            // Pass token directly to avoid React state race condition —
            // setBearerToken hasn't re-rendered yet when this fires.
            onAuthenticated(data.token);
        };

        window.addEventListener('message', handleMessage);
        return () => window.removeEventListener('message', handleMessage);
    }, [isEmbed, setBearerToken, onAuthenticated]);

    // Cleanup on unmount — close popup and stop polling
    useEffect(() => {
        return () => {
            if (pollRef.current) clearInterval(pollRef.current);
            if (popupRef.current && !popupRef.current.closed) {
                popupRef.current.close();
            }
        };
    }, []);

    // Open popup for embed auth
    const handleOpenPopup = useCallback(() => {
        setError(null);
        const origin = encodeURIComponent(window.location.origin);
        const popupUrl = `${APP_CONFIG.BASE_URL}/login?mode=popup&origin=${origin}`;

        const popup = window.open(
            popupUrl,
            'vox-pop-auth',
            'width=480,height=700,menubar=no,toolbar=no,location=yes,status=no',
        );

        if (!popup) {
            setError('Popup blocked. Please allow popups for this site.');
            return;
        }

        popupRef.current = popup;
        setPhase('popup-waiting');

        // Poll to detect if popup was closed without completing auth
        pollRef.current = setInterval(() => {
            if (popup.closed) {
                if (pollRef.current) {
                    clearInterval(pollRef.current);
                    pollRef.current = null;
                }
                // Only go back if we haven't received the auth message
                setPhase((current) => {
                    if (current === 'popup-waiting') return 'popup-prompt';
                    return current;
                });
                popupRef.current = null;
            }
        }, TIMING.POPUP_CLOSED_POLL);
    }, []);

    // Create session cookie after successful auth (on-site flow only).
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

        if (!authService || !recaptchaRef.current) {
            setError('Authentication not ready. Please try again.');
            setIsProcessing(false);
            return;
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
    }, [authService, recaptchaRef]);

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
                {/* CONFIRM — Returning user with phone (on-site only) */}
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

                {/* DIAL PAD — Enter phone number (on-site only) */}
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

                {/* OTP — Enter verification code (on-site only) */}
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

                {/* POPUP PROMPT — "Sign in to reply" button (embed only) */}
                {phase === 'popup-prompt' && (
                    <motion.div
                        key="popup-prompt"
                        initial={{ opacity: 0, y: 8 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -8 }}
                        className="flex flex-col items-center gap-3"
                    >
                        <p className="text-xs text-muted-foreground text-center">
                            Sign in to send your reply
                        </p>
                        <motion.button
                            type="button"
                            onClick={handleOpenPopup}
                            className="flex items-center gap-2 px-5 py-2.5 rounded-full bg-primary text-primary-foreground text-sm font-medium shadow-md"
                            whileHover={{ scale: 1.02 }}
                            whileTap={{ scale: 0.98 }}
                        >
                            <Phone className="h-4 w-4" />
                            Sign in with phone
                            <ExternalLink className="h-3 w-3 opacity-60" />
                        </motion.button>
                        {error && (
                            <p className="text-xs text-destructive text-center max-w-[220px]">
                                {error}
                            </p>
                        )}
                    </motion.div>
                )}

                {/* POPUP WAITING — Spinner while popup is open (embed only) */}
                {phase === 'popup-waiting' && (
                    <motion.div
                        key="popup-waiting"
                        initial={{ opacity: 0, y: 8 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -8 }}
                        className="flex flex-col items-center gap-3"
                    >
                        <Loader2 className="h-8 w-8 text-primary animate-spin" />
                        <p className="text-xs text-muted-foreground text-center">
                            Complete sign-in in the popup...
                        </p>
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
