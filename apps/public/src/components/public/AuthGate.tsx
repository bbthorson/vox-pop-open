'use client';

import { useState, useCallback, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { AtSign, Check, Phone } from 'lucide-react';
import { useAuthState } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';
import { describeAuthError } from '@vox-pop/web-auth/lib/auth/auth-error-messages';
import { usePhoneOtpFlow } from '@vox-pop/web-auth/components/auth/use-phone-otp-flow';
import { PhoneInput } from '@vox-pop/web-auth/components/auth/PhoneInput';
import { formatPhone } from '@vox-pop/web-auth/lib/phone-format';
import { APP_CONFIG } from '@vox-pop/bff-client/config/app';
import { OtpInput } from './OtpInput';
import { Button } from '@vox-pop/ui/components/ui/button';
import { resolveBase } from '@vox-pop/bff-client/client';
import { stageRecording, startAtprotoSignIn } from '@/lib/atproto-responder';
import { useTurnstile } from '@/lib/turnstile';

type AuthMethod = 'atproto' | 'phone';
const LAST_AUTH_METHOD_KEY = 'voxpop:reply-auth-method';

function readRememberedMethod(): AuthMethod | null {
    try {
        const value = localStorage.getItem(LAST_AUTH_METHOD_KEY);
        return value === 'atproto' || value === 'phone' ? value : null;
    } catch {
        return null;
    }
}

function rememberMethod(method: AuthMethod): void {
    try {
        localStorage.setItem(LAST_AUTH_METHOD_KEY, method);
    } catch {
        // Ignore storage errors (private mode, etc.).
    }
}

function emitAuthGateMetric(
    event: 'gate_open' | 'method_selected' | 'auth_completed',
    method: AuthMethod,
    defaultMethod: AuthMethod,
): void {
    try {
        const base = resolveBase();
        void fetch(`${base}/metrics/auth-gate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ event, method, defaultMethod, surface: 'prompt_page' }),
            keepalive: true,
        }).catch(() => undefined);
    } catch {
        // Never block auth on a metric beacon.
    }
}

type AuthGatePhase =
    | 'confirm'     // Returning user — confirm identity
    | 'dialpad'     // Enter phone number
    | 'otp'         // Enter verification code
    | 'atproto'     // Enter an AT Protocol handle instead of a phone number
    | 'verifying'   // Completing auth + session
    | 'ready';      // Auth complete, proceed with action

/** The prompt being answered, for the AT Protocol round trip and its copy. */
export interface ReplyTarget {
    promptId: string;
    /** The creator's Vox Pop handle. AT Protocol sign-in needs it to come back here. */
    creatorHandle?: string | null;
    /** How the consent copy names the creator. */
    creatorName: string;
}

interface AuthGateProps {
    /** Called when auth is complete and the user is verified. */
    onAuthenticated: () => void;
    /**
     * The recording waiting on this sign-in. AT Protocol sign-in leaves the
     * page, so it stages this first; without one (the `?pending=` handoff) the
     * recording is already staged and named in the URL.
     */
    audioBlob?: Blob;
    /**
     * The prompt being answered. Without one (`/account`) the gate offers only
     * the SMS code: AT Protocol sign-in returns to a prompt page.
     */
    replyTarget?: ReplyTarget;
    /** Why the last AT Protocol sign-in failed, shown above the choices. */
    notice?: string | null;
    /**
     * No `onCancel` here: cancellation is the SHEET's concern, not the gate's.
     * `AuthGateSheet` wires Radix's `onOpenChange` (close button, backdrop, Esc)
     * straight to the context's `handlers.onCancel`. The gate used to take the
     * callback only to publish it on a `bottomDotAction` channel that nothing
     * ever rendered — see TwoDotsAuthContext's historical note.
     */
}

/**
 * AuthGate — atproto-first auth with phone-OTP fallback on the public prompt page.
 *
 * Rendered inside `AuthGateSheet` (a bottom sheet) when the user wants to
 * submit a reply. On prompt pages (`replyTarget` present), leads with AT
 * Protocol unless the visitor previously used phone on this device
 * (`specs/future/atproto-first-replies.md` § 2). Without `replyTarget`
 * (`/account`), opens on phone OTP.
 */
export function AuthGate({
    onAuthenticated,
    audioBlob,
    replyTarget,
    notice,
}: AuthGateProps) {
    // Read auth state via the port; `user` here is the canonical
    // `{ uid, phoneNumber }` (this gate only reads `user.phoneNumber`).
    const authState = useAuthState();
    const user = authState.status === 'signed-in' ? authState.user : null;

    const { enabled: botCheckEnabled, containerRef: botCheckRef, getToken: getCaptchaToken } = useTurnstile();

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
        resend,
        resendCooldown,
    } = usePhoneOtpFlow({ getCaptchaToken });

    const canUseAtproto = !!replyTarget?.creatorHandle;
    const defaultMethod: AuthMethod = canUseAtproto
        ? readRememberedMethod() === 'phone'
            ? 'phone'
            : 'atproto'
        : 'phone';

    // Returning = already signed in by either door: a phone number from the SMS
    // code, or a handle from AT Protocol sign-in.
    const isReturningUser = !!user && (!!user.phoneNumber || !!user.atprotoHandle);
    const [phase, setPhase] = useState<AuthGatePhase>(() =>
        isReturningUser ? 'confirm' : defaultMethod === 'atproto' ? 'atproto' : 'dialpad',
    );

    // Emit one gate_open metric per mount for unauthenticated visitors on prompt pages.
    const didLogGateOpen = useRef(false);
    useEffect(() => {
        if (didLogGateOpen.current) return;
        didLogGateOpen.current = true;
        if (!isReturningUser && canUseAtproto) {
            emitAuthGateMetric('gate_open', defaultMethod, defaultMethod);
        }
    }, [isReturningUser, canUseAtproto, defaultMethod]);

    // Set once the user explicitly chooses a method from the confirm or gate screen.
    const [dialpadRequested, setDialpadRequested] = useState(false);

    // Keep the initial-phase promotion when auth settles after mount.
    useEffect(() => {
        if (isReturningUser && (phase === 'dialpad' || phase === 'atproto') && !dialpadRequested) {
            setPhase('confirm');
        }
    }, [isReturningUser, phase, dialpadRequested]);

    // When `replyTarget` toggles between present and absent in the same mount
    // (e.g. navigating or testing), ensure `atproto` never lingers without one.
    useEffect(() => {
        if (!canUseAtproto && phase === 'atproto') {
            setPhase('dialpad');
        }
    }, [canUseAtproto, phase]);

    // The `confirm` phase (returning user) is separate from the OTP flow, so
    // it carries its own in-flight + error state rather than the hook's.
    const [isConfirming, setIsConfirming] = useState(false);
    const [confirmError, setConfirmError] = useState<string | null>(null);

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
    }, [sendOtp, phoneDigits]);

    // AT Protocol sign-in: stage the recording (the page is about to be left),
    // then hand over to apps/web, which sends the replier to their PDS and back
    // here. `lib/atproto-responder.ts` has the round trip.
    const [atprotoHandle, setAtprotoHandle] = useState('');
    const [atprotoBusy, setAtprotoBusy] = useState(false);
    const [atprotoError, setAtprotoError] = useState<string | null>(null);

    const handleAtprotoContinue = useCallback(async () => {
        if (!replyTarget?.creatorHandle) return;
        setAtprotoBusy(true);
        setAtprotoError(null);
        rememberMethod('atproto');
        emitAuthGateMetric('auth_completed', 'atproto', defaultMethod);
        try {
            const current = new URLSearchParams(window.location.search).get('pending');
            const pendingId = audioBlob
                ? await stageRecording(audioBlob, replyTarget.promptId)
                : current;
            const path = `/@${encodeURIComponent(replyTarget.creatorHandle)}/${encodeURIComponent(replyTarget.promptId)}`;
            startAtprotoSignIn(
                atprotoHandle,
                pendingId ? `${path}?pending=${encodeURIComponent(pendingId)}` : path,
            );
            // The page is navigating away; leave the button busy.
        } catch (stageErr) {
            setAtprotoError(stageErr instanceof Error ? stageErr.message : "Couldn't save your recording.");
            setAtprotoBusy(false);
        }
    }, [audioBlob, replyTarget, atprotoHandle, defaultMethod]);

    // Handle OTP verification.
    const handleVerifyOtp = useCallback(async (code: string) => {
        const res = await verifyOtp(code);
        if (!res.ok) return; // `otpError` is set by the hook.

        rememberMethod('phone');
        if (canUseAtproto) emitAuthGateMetric('auth_completed', 'phone', defaultMethod);
        setPhase('ready');
        try {
            onAuthenticated();
        } catch (submitErr) {
            console.error('Post-auth action failed:', submitErr);
        }
    }, [verifyOtp, onAuthenticated, canUseAtproto, defaultMethod]);

    return (
        <div className="w-full h-full grow flex flex-col items-center justify-center">
            <AnimatePresence mode="wait">
                {/* CONFIRM — Returning user, by phone or by AT Protocol */}
                {phase === 'confirm' && user && (user.phoneNumber || user.atprotoHandle) && (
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
                            {user.phoneNumber ? (
                                <Phone className="h-3.5 w-3.5 text-ink-muted" />
                            ) : (
                                <AtSign className="h-3.5 w-3.5 text-ink-muted" />
                            )}
                            <span className="text-sm font-medium text-ink-strong">
                                {user.phoneNumber ? formatPhone(user.phoneNumber) : user.atprotoHandle}
                            </span>
                        </div>
                        {!user.phoneNumber && (
                            <p className="text-2xs text-ink-subtle text-center leading-snug max-w-xs">
                                {replyTarget?.creatorName ?? 'The creator'} will see your handle with your reply.
                                Your reply stays private and is not posted to your account.
                            </p>
                        )}
                        <div className="flex flex-col items-center gap-2 mt-1">
                            <motion.button
                                type="button"
                                onClick={handleConfirm}
                                disabled={isConfirming}
                                aria-busy={isConfirming || undefined}
                                className="min-h-11 px-5 py-2 rounded-full bg-primary text-primary-foreground text-sm font-medium shadow-md disabled:cursor-wait"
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
                                    className="min-h-11 inline-flex items-center px-2 text-xs text-ink-subtle hover:text-ink-strong transition-colors"
                                >
                                    {user.phoneNumber ? 'Use a different number' : 'Use a different account'}
                                </button>
                            )}
                        </div>
                        {confirmError && (
                            <p role="alert" className="text-xs text-destructive">{confirmError}</p>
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
                        {notice && (
                            <p role="alert" className="text-xs text-destructive text-center">{notice}</p>
                        )}
                        <form
                            className="flex flex-col gap-3 w-full"
                            onSubmit={(e) => {
                                e.preventDefault();
                                if (isPhoneComplete && !isProcessing) void handleDial();
                            }}
                        >
                            <PhoneInput
                                variant="plain"
                                countryCode={countryCode}
                                onCountryChange={setCountryCode}
                                digits={phoneDigits}
                                onDigitsChange={setPhoneDigits}
                                disabled={isProcessing}
                                autoFocus
                                inputClassName="min-w-0 flex-1 rounded-md border border-input bg-surface-raised text-ink-strong px-3 py-2 text-sm placeholder:text-ink-subtle focus:outline-hidden focus:ring-2 focus:ring-primary"
                            />
                            {otpError && (
                                <p role="alert" className="text-xs text-destructive">{describeAuthError(otpError).message}</p>
                            )}
                            <Button
                                type="submit"
                                className="w-full"
                                isLoading={isProcessing}
                                disabled={!isPhoneComplete}
                            >
                                Send code
                            </Button>
                        </form>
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
                            the BFF (Twilio Verify) and loads no auth SDK,
                            no reCAPTCHA script, and no Google origin at all —
                            so the notice told users their data was going
                            somewhere it wasn't, and Google's terms are not the
                            terms that govern this step. Google requires that
                            branding *when* reCAPTCHA runs; showing it when it
                            doesn't is a misstatement, not a safe default.
 The bot check that can run here is
                            Cloudflare Turnstile, so the notice is Cloudflare's
                            and shows only when the check is switched on. */}
                        {botCheckEnabled && (
                            <p className="text-2xs text-ink-subtle text-center leading-snug">
                                Protected by Cloudflare Turnstile. See Cloudflare&rsquo;s{' '}
                                <a
                                    href="https://www.cloudflare.com/turnstile-privacy-policy/"
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="underline underline-offset-2 hover:text-ink-muted"
                                >
                                    privacy notice
                                </a>
                                .
                            </p>
                        )}
                        {/* No VoIP caveat either ("VoIP numbers are not
                            supported"). Twilio Verify does not carry that
                            restriction by default, so the line would turn away
                            responders whose numbers work fine. */}
                        {canUseAtproto && (
                            <button
                                type="button"
                                onClick={() => {
                                    setDialpadRequested(true);
                                    emitAuthGateMetric('method_selected', 'atproto', defaultMethod);
                                    setPhase('atproto');
                                }}
                                className="text-xs text-ink-subtle hover:text-ink-strong transition-colors"
                            >
                                Sign in with Bluesky or AT Protocol instead
                            </button>
                        )}
                    </motion.div>
                )}

                {/* AT PROTOCOL — default on prompt pages (`atproto-first-replies.md` § 2). */}
                {phase === 'atproto' && replyTarget && (
                    <motion.div
                        key="atproto"
                        initial={{ opacity: 0, y: 8 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -8 }}
                        className="flex flex-col gap-3 w-full"
                    >
                        {notice && (
                            <p role="alert" className="text-xs text-destructive text-center">{notice}</p>
                        )}
                        <form
                            className="flex flex-col gap-3"
                            onSubmit={(e) => {
                                e.preventDefault();
                                void handleAtprotoContinue();
                            }}
                        >
                            <label htmlFor="atproto-handle" className="text-xs text-ink-subtle">
                                Reply as your atproto account
                            </label>
                            <input
                                id="atproto-handle"
                                type="text"
                                inputMode="url"
                                autoCapitalize="none"
                                autoCorrect="off"
                                spellCheck={false}
                                autoFocus
                                placeholder="you.bsky.social"
                                value={atprotoHandle}
                                onChange={(e) => setAtprotoHandle(e.target.value)}
                                disabled={atprotoBusy}
                                className="rounded-md border border-input bg-surface-raised text-ink-strong px-3 py-2 text-sm placeholder:text-ink-subtle focus:outline-hidden focus:ring-2 focus:ring-primary"
                            />
                            {atprotoError && <p role="alert" className="text-xs text-destructive">{atprotoError}</p>}
                            <Button
                                type="submit"
                                className="w-full"
                                isLoading={atprotoBusy}
                                disabled={atprotoHandle.trim().length < 3}
                            >
                                Continue
                            </Button>
                        </form>
                        {/* Consent and privacy, for this door. What the
                            replier is agreeing to differs from the SMS line
                            above: no phone number, a handle the creator sees,
                            and nothing written to the replier's own account. */}
                        <p className="text-2xs text-ink-subtle text-center leading-snug">
                            You&rsquo;ll sign in on your own server and come back here. We only
                            confirm who you are: we don&rsquo;t post anything or read your
                            account. Your reply stays private, kept with{' '}
                            {replyTarget.creatorName}&rsquo;s Vox Pop account, and{' '}
                            {replyTarget.creatorName} sees your handle with it. See our{' '}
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
                        <button
                            type="button"
                            onClick={() => {
                                setDialpadRequested(true);
                                emitAuthGateMetric('method_selected', 'phone', defaultMethod);
                                setPhase('dialpad');
                            }}
                            disabled={atprotoBusy}
                            className="min-h-11 inline-flex items-center justify-center px-2 text-xs text-ink-subtle hover:text-ink-strong transition-colors"
                        >
                            No account? Use your phone number
                        </button>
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
                        role="status"
                        initial={{ opacity: 0, scale: 0.8 }}
                        animate={{ opacity: 1, scale: 1 }}
                        exit={{ opacity: 0 }}
                        className="flex flex-col items-center gap-2"
                    >
                        <div className="w-10 h-10 rounded-full bg-success/20 flex items-center justify-center">
                            <Check className="h-5 w-5 text-success" aria-hidden="true" />
                        </div>
                        <span className="text-xs text-ink-muted">Connected</span>
                    </motion.div>
                )}
            </AnimatePresence>
            {/* Outside the phases: a resend on the code step needs it too. Empty
                unless Cloudflare asks this visitor to click. */}
            <div ref={botCheckRef} className="mt-3" />
        </div>
    );
}
