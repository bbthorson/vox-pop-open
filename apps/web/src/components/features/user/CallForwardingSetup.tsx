'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Button } from '@vox-pop/ui/components/ui/button';
import { Input } from '@vox-pop/ui/components/ui/input';
import { Phone, CheckCircle, AlertCircle, Loader2, Copy, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { ApiError } from '@vox-pop/bff-client/client';
import { TIER_REQUIRED } from 'shared/types/features';
import { StepProgressBar } from '@vox-pop/ui/components/ui/step-progress-bar';
import { FeatureUpsell } from '@/components/features/billing/FeatureUpsell';
import { useViewerTier } from '@/hooks/use-viewer-tier';
import { toE164US } from '@vox-pop/web-auth/lib/phone-format';
// The kill-switch moved into @vox-pop/shared once apps/mobile grew its own
// forwarding wizard — a flag copied per client is a flag that gets flipped in
// one of them. The enforcing half is still TELEPHONY_DEDICATED_NUMBERS_ENABLED
// on the service; see the constant's doc comment for the gcloud command.
import { DEDICATED_NUMBERS_ENABLED } from 'shared/types/channels';
import { legacyTierFor, numberKindOf, type NumberKind } from 'shared/types/records';

type WizardStep = 'idle' | 'phone-input' | 'tier-select' | 'instructions' | 'verifying' | 'verified' | 'failed';

interface ForwardingConfig {
    phoneNumber: string;
    lineType: string | null;
    carrier: string | null;
    /** Shared vs. dedicated number. Absent from a telephony deploy that predates the rename. */
    numberKind?: NumberKind;
    /** The old name for `numberKind`. Read both through `numberKindOf`. */
    tier?: 'free' | 'paid';
    voxpopNumber: string;
    verificationStatus: string;
    verificationAttempts: number;
    failureReason: string | null;
    enabled: boolean;
}

interface ForwardingInstructions {
    carrier: { id: string; name: string } | null;
    steps: string[];
    isKnownCarrier: boolean;
}

interface SetupResponse {
    config: ForwardingConfig;
    instructions: ForwardingInstructions;
}

const STEP_PROGRESS: Record<WizardStep, number> = {
    'idle': 0,
    'phone-input': 20,
    'tier-select': 40,
    'instructions': 60,
    'verifying': 80,
    'verified': 100,
    'failed': 80,
};

/**
 * Turn a caught error into the feature id of the gate that refused it, or null
 * if it wasn't a gate refusal.
 *
 * Branches on `code`, never on `message`: the message is server-authored prose
 * and a copy edit there would otherwise silently change what this component
 * renders. The 403 carries `TierRequiredError` (`shared/types/features`)
 * precisely so a client has something stable to match on.
 */
function tierRefusal(err: unknown): boolean {
    return err instanceof ApiError && err.status === 403 && err.code === TIER_REQUIRED;
}

export default function CallForwardingSetup() {
    const authenticatedApi = useAuthenticatedApi();
    const api = authenticatedApi.telephony;
    // Read up front so a free account never starts a wizard it can't finish.
    // This is copy, not the gate — enforcement is `requireCreatorPro()` on the
    // two telephony routes that spend. See the hook's docblock.
    const { isCreatorPro, isLoading: tierLoading } = useViewerTier();
    // Set when a spend route refuses at submit. Should be unreachable given the
    // check above, but the two can legitimately disagree: a plan can lapse
    // mid-session, and `useViewerTier` deliberately fails to `free` on a read
    // error, which the server would not. Belt and braces — the alternative is
    // rendering a raw 403 message where an upsell belongs.
    const [gatedFeature, setGatedFeature] = useState<boolean>(false);
    const [step, setStep] = useState<WizardStep>('idle');
    const [phone, setPhone] = useState('');
    const [loading, setLoading] = useState(false);
    const [initialLoading, setInitialLoading] = useState(true);
    const [config, setConfig] = useState<ForwardingConfig | null>(null);
    const [instructions, setInstructions] = useState<ForwardingInstructions | null>(null);
    const [lineInfo, setLineInfo] = useState<{ lineType: string | null; carrier: string | null } | null>(null);
    const [error, setError] = useState<string | null>(null);
    const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

    // NB on the `api` dependency threaded through every hook below: it is
    // referentially STABLE, so listing it never re-runs an effect or rebuilds a
    // callback. `useAuthenticatedApi` memoizes on the `AuthPort` from context,
    // and the provider passes `getFirebaseAuthAdapter()` — a module singleton.
    // It was previously omitted, which was correct only by accident of that
    // three-layers-away invariant; if the adapter ever stops being a singleton,
    // omitting it would silently become a stale-closure bug with no lint signal.
    // Listing it makes these hooks correct regardless.

    // Load existing config on mount
    useEffect(() => {
        (async () => {
            try {
                const res = await api.get<{ data: ForwardingConfig }>('/users/me/call-forwarding');
                setConfig(res.data);
                if (res.data.verificationStatus === 'verified' && res.data.enabled) {
                    setStep('verified');
                    return;
                }

                if (res.data.verificationStatus === 'failed') {
                    setStep('failed');
                } else if (res.data.verificationStatus === 'verifying') {
                    setStep('verifying');
                } else {
                    setStep('instructions');
                }

                // The dial codes only ever came back from the POST at setup, so
                // anyone returning to a half-finished config used to land on the
                // instructions step with an empty step list — no codes, exactly
                // when they came back for the codes. They are re-derivable from
                // the stored carrier + number, which is what this route does.
                // Failure is non-fatal: the number above the list is still the
                // actionable part.
                try {
                    const steps = await api.get<{ data: ForwardingInstructions }>(
                        '/users/me/call-forwarding/instructions',
                    );
                    setInstructions(steps.data);
                } catch {
                    // Leave `instructions` null — the list renders empty.
                }
            } catch {
                // No config — show idle
                setStep('idle');
            } finally {
                setInitialLoading(false);
            }
        })();
    }, [api]);

    // Polling for verification result
    useEffect(() => {
        if (step !== 'verifying') {
            if (pollRef.current) clearInterval(pollRef.current);
            return;
        }

        let elapsed = 0;
        pollRef.current = setInterval(async () => {
            elapsed += 3000;
            if (elapsed > 60000) {
                clearInterval(pollRef.current!);
                setStep('failed');
                setError('Verification timed out. Your carrier may not have forwarded the call.');
                return;
            }
            try {
                const res = await api.get<{ data: ForwardingConfig }>('/users/me/call-forwarding');
                setConfig(res.data);
                if (res.data.verificationStatus === 'verified') {
                    clearInterval(pollRef.current!);
                    setStep('verified');
                    toast.success('Call forwarding verified!');
                } else if (res.data.verificationStatus === 'failed') {
                    clearInterval(pollRef.current!);
                    setStep('failed');
                    setError(res.data.failureReason || 'Verification failed');
                }
            } catch {
                // Continue polling
            }
        }, 3000);

        return () => {
            if (pollRef.current) clearInterval(pollRef.current);
        };
    }, [step, api]);

    const handleCheckPhone = useCallback(async () => {
        const e164 = toE164US(phone);
        if (!e164) {
            setError('Please enter a valid phone number.');
            return;
        }

        setLoading(true);
        setError(null);
        try {
            const res = await api.get<{ data: { lineType: string | null; carrier: string | null } }>(
                `/users/me/phone-lookup?phone=${encodeURIComponent(e164)}`,
            );
            setLineInfo(res.data);
            setStep('tier-select');
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to check phone number');
        } finally {
            setLoading(false);
        }
    }, [phone, api]);

    const handleSetupForwarding = useCallback(async (numberKind: NumberKind) => {
        const e164 = toE164US(phone);
        if (!e164) {
            setError('Please enter a valid phone number.');
            return;
        }

        setLoading(true);
        setError(null);
        try {
            const res = await api.post<{ data: SetupResponse }>('/users/me/call-forwarding', {
                phoneNumber: e164,
                numberKind,
                // The old name, for a telephony deploy that predates the rename.
                tier: legacyTierFor(numberKind),
            });
            setConfig(res.data.config);
            setInstructions(res.data.instructions);
            setStep('instructions');
        } catch (err) {
            if (tierRefusal(err)) {
                // Swap the wizard for the upsell rather than showing the 403's
                // message in the red error strip — a refusal that reads as a
                // failure is a worse outcome than one that reads as an offer.
                setGatedFeature(true);
                setStep('idle');
                return;
            }
            setError(err instanceof Error ? err.message : 'Failed to setup forwarding');
        } finally {
            setLoading(false);
        }
    }, [phone, api]);

    const handleVerify = useCallback(async () => {
        setLoading(true);
        setError(null);
        try {
            await api.post('/users/me/call-forwarding/verify');
            setStep('verifying');
        } catch (err) {
            if (tierRefusal(err)) {
                // Reachable for real: someone who set forwarding up while paid
                // and let the plan lapse before verifying. Their config still
                // exists — and DELETE stays open, per "gate the spend, not the
                // teardown" — so the upsell replaces the verify step only.
                setGatedFeature(true);
                return;
            }
            setError(err instanceof Error ? err.message : 'Failed to start verification');
        } finally {
            setLoading(false);
        }
    }, [api]);

    const handleRemove = useCallback(async () => {
        setLoading(true);
        try {
            await api.delete('/users/me/call-forwarding');
            setConfig(null);
            setInstructions(null);
            setLineInfo(null);
            setPhone('');
            setStep('idle');
            toast.success('Call forwarding removed.');
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Failed to remove');
        } finally {
            setLoading(false);
        }
    }, [api]);

    const copyToClipboard = useCallback((text: string) => {
        navigator.clipboard.writeText(text);
        toast.success('Copied to clipboard');
    }, []);

    if (initialLoading) {
        return (
            <div className="flex items-center gap-2 text-muted-foreground text-sm">
                <Loader2 className="h-4 w-4 animate-spin" />
                Loading...
            </div>
        );
    }

    // Show the upsell once we KNOW the viewer is free — `tierLoading` is
    // excluded so a paying account never sees a flash of "upgrade" while its
    // own profile is in flight. `gatedFeature` is the server having the last
    // word: it wins over the client's read, which is the correct precedence
    // (the server is the gate; this is copy).
    const showUpsell = gatedFeature || (!tierLoading && !isCreatorPro);

    return (
        // No self-titling header. This renders inside a `SettingsGroup` already
        // headed "Call forwarding" with the same sentence under it, so the
        // component's own copy of both was the heading twice in a row — and the
        // two had already drifted ("VoxPop" vs "Vox Pop"). The group owns the
        // title; this owns the wizard.
        <div className="space-y-4">
            {step !== 'idle' && step !== 'verified' && (
                <div className="relative">
                    <StepProgressBar value={STEP_PROGRESS[step]} aria-label="Setup progress" className="relative h-1 rounded-full" />
                </div>
            )}

            {error && (
                <div className="p-3 bg-destructive/10 text-destructive text-sm rounded-md flex items-start gap-2">
                    <AlertCircle className="h-4 w-4 mt-0.5 flex-shrink-0" />
                    {error}
                </div>
            )}

            {/* The gate, rendered BEFORE the wizard rather than after it. A free
                account used to enter a phone number, wait on a Twilio line-type
                lookup, pick a tier, and only then meet a 403 — five steps of
                work discarded at submit.

                A BANNER rather than a replacement for the whole component, so
                an account that set forwarding up while paid and then lapsed
                still sees its config and its Remove button: "gate the spend,
                not the teardown". A locked delete would strand a live carrier
                redirect only Vox Pop can release. */}
            {showUpsell && <FeatureUpsell feature="telephony.call-forwarding" />}

            {/* Idle — Start button. Suppressed under the upsell (there is
                nothing to start) and while the tier is still unknown, so the
                button never flashes available and then vanishes. */}
            {step === 'idle' && !showUpsell && (
                <Button
                    variant="outline"
                    size="sm"
                    disabled={tierLoading}
                    onClick={() => { setStep('phone-input'); setError(null); }}
                >
                    <Phone className="h-4 w-4 mr-2" />
                    Set Up Call Forwarding
                </Button>
            )}

            {/* Phone Input */}
            {step === 'phone-input' && (
                <div className="space-y-3">
                    <p className="text-sm text-muted-foreground">
                        Enter the phone number you want to forward to VoxPop.
                    </p>
                    <div className="flex gap-2">
                        <div className="flex items-center px-3 border rounded-md bg-muted text-sm h-9">+1</div>
                        <Input
                            type="tel"
                            placeholder="(555) 123-4567"
                            value={phone}
                            onChange={(e) => setPhone(e.target.value)}
                            maxLength={14}
                            className="h-9"
                            autoFocus
                        />
                    </div>
                    <div className="flex gap-2">
                        <Button size="sm" onClick={handleCheckPhone} disabled={loading}>
                            {loading ? <Loader2 className="h-3 w-3 animate-spin mr-1" /> : null}
                            Check My Number
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => { setStep('idle'); setError(null); }}>
                            Cancel
                        </Button>
                    </div>
                </div>
            )}

            {/* Tier Select */}
            {step === 'tier-select' && lineInfo && (
                <div className="space-y-3">
                    {lineInfo.carrier && (
                        <p className="text-sm text-muted-foreground">
                            Carrier: <span className="font-medium text-foreground">{lineInfo.carrier}</span>
                            {lineInfo.lineType && <> &middot; {lineInfo.lineType}</>}
                        </p>
                    )}

                    <div className="grid gap-3 sm:grid-cols-2">
                        <button
                            onClick={() => handleSetupForwarding('shared')}
                            disabled={loading}
                            className="p-4 rounded-lg border border-border hover:border-primary/50 text-left transition-colors"
                        >
                            <p className="text-sm font-medium text-foreground">Free</p>
                            <p className="text-xs text-muted-foreground mt-1">
                                Shared number. Works with most US carriers. Requires verification.
                            </p>
                        </button>

                        <button
                            onClick={() => handleSetupForwarding('dedicated')}
                            disabled={loading || !DEDICATED_NUMBERS_ENABLED}
                            aria-disabled={!DEDICATED_NUMBERS_ENABLED}
                            title={
                                DEDICATED_NUMBERS_ENABLED
                                    ? undefined
                                    : 'Dedicated numbers are temporarily unavailable'
                            }
                            className={
                                DEDICATED_NUMBERS_ENABLED
                                    ? 'p-4 rounded-lg border border-border hover:border-primary/50 text-left transition-colors'
                                    : 'p-4 rounded-lg border border-border/60 bg-muted/30 text-left opacity-60 cursor-not-allowed'
                            }
                        >
                            <p className="text-sm font-medium text-foreground">
                                Dedicated Number
                                <span className="text-xs text-muted-foreground ml-1">~$1.15/mo</span>
                            </p>
                            <p className="text-xs text-muted-foreground mt-1">
                                Your own VoxPop number. Most reliable. Works with all carriers.
                            </p>
                            {!DEDICATED_NUMBERS_ENABLED && (
                                <p className="text-xs font-medium text-muted-foreground mt-2">
                                    Temporarily unavailable
                                </p>
                            )}
                        </button>
                    </div>

                    {loading && (
                        <div className="flex items-center gap-2 text-sm text-muted-foreground">
                            <Loader2 className="h-4 w-4 animate-spin" />
                            Setting up...
                        </div>
                    )}

                    <Button size="sm" variant="ghost" onClick={() => setStep('phone-input')}>
                        Back
                    </Button>
                </div>
            )}

            {/* Instructions */}
            {step === 'instructions' && (instructions || config) && (
                <div className="space-y-3">
                    <p className="text-sm text-muted-foreground">
                        Follow these steps to forward your calls, then verify the setup.
                    </p>

                    {config?.voxpopNumber && (
                        <div className="flex items-center gap-2 p-2 bg-muted rounded-md">
                            <code className="text-xs font-mono flex-1 select-all">{config.voxpopNumber}</code>
                            <button
                                onClick={() => copyToClipboard(config.voxpopNumber)}
                                className="text-muted-foreground hover:text-foreground"
                            >
                                <Copy className="h-3.5 w-3.5" />
                            </button>
                        </div>
                    )}

                    <ol className="space-y-2 text-sm">
                        {(instructions?.steps || []).map((step, i) => (
                            <li key={i} className="flex gap-2">
                                <span className="text-muted-foreground flex-shrink-0">{i + 1}.</span>
                                <span>{step}</span>
                            </li>
                        ))}
                    </ol>

                    <div className="flex gap-2">
                        <Button size="sm" onClick={handleVerify} disabled={loading}>
                            {loading ? <Loader2 className="h-3 w-3 animate-spin mr-1" /> : null}
                            I&apos;ve Done This — Verify Now
                        </Button>
                        <Button size="sm" variant="ghost" onClick={handleRemove} disabled={loading}>
                            Cancel Setup
                        </Button>
                    </div>
                </div>
            )}

            {/* Verifying */}
            {step === 'verifying' && (
                <div className="space-y-3">
                    <div className="flex items-center gap-3 p-4 rounded-lg border border-primary/20 bg-primary/5">
                        <Loader2 className="h-5 w-5 animate-spin text-primary flex-shrink-0" />
                        <div>
                            <p className="text-sm font-medium text-foreground">Calling your phone...</p>
                            <p className="text-xs text-muted-foreground">
                                Let it ring and forward to VoxPop. This may take up to 30 seconds.
                            </p>
                        </div>
                    </div>
                </div>
            )}

            {/* Verified */}
            {step === 'verified' && config && (
                <div className="space-y-3">
                    <div className="p-3 rounded-lg border border-success/20 bg-success/5 flex items-center gap-3">
                        <CheckCircle className="h-5 w-5 text-success flex-shrink-0" />
                        <div>
                            <p className="text-sm font-medium text-success">Forwarding Active</p>
                            <p className="text-xs text-muted-foreground">
                                {config.phoneNumber} &rarr; {config.voxpopNumber}
                                {numberKindOf(config) === 'dedicated' && ' (dedicated)'}
                            </p>
                        </div>
                    </div>
                    <Button
                        size="sm"
                        variant="outline"
                        className="text-destructive border-destructive/30 hover:bg-destructive/10"
                        onClick={handleRemove}
                        disabled={loading}
                    >
                        <Trash2 className="h-3.5 w-3.5 mr-1" />
                        Remove Forwarding
                    </Button>
                </div>
            )}

            {/* Failed */}
            {step === 'failed' && (
                <div className="space-y-3">
                    <div className="p-3 rounded-lg border border-destructive/20 bg-destructive/5 flex items-start gap-3">
                        <AlertCircle className="h-5 w-5 text-destructive flex-shrink-0 mt-0.5" />
                        <div>
                            <p className="text-sm font-medium text-destructive">Verification Failed</p>
                            <p className="text-xs text-muted-foreground mt-1">
                                {config?.failureReason || error || 'Your carrier may not support the forwarding header needed for the free tier.'}
                            </p>
                        </div>
                    </div>
                    <div className="flex gap-2">
                        <Button size="sm" onClick={() => { setError(null); setStep('instructions'); }}>
                            Try Again
                        </Button>
                        {/* Hidden rather than greyed while provisioning is off: this
                            one deletes the working config before it navigates, so an
                            inert-looking button would still be destructive. */}
                        {DEDICATED_NUMBERS_ENABLED && config && numberKindOf(config) === 'shared' && (
                            <Button size="sm" variant="outline" onClick={async () => {
                                await handleRemove();
                                setStep('tier-select');
                            }}>
                                Upgrade to Dedicated Number
                            </Button>
                        )}
                        <Button size="sm" variant="ghost" onClick={handleRemove} disabled={loading}>
                            Remove
                        </Button>
                    </div>
                </div>
            )}
        </div>
    );
}
