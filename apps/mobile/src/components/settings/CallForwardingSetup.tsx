import type { NumberKind } from '@vox-pop/shared/types/records';
import { DEDICATED_NUMBERS_ENABLED } from '@vox-pop/shared/types/channels';
import { formatPhone, formatPhoneDisplay, toE164US } from '@vox-pop/web-auth/lib/phone-format';
import * as Clipboard from 'expo-clipboard';
import { AlertCircle, CheckCircle, Copy, Phone, Trash2 } from 'lucide-react-native';
import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator } from 'react-native';
import { Button } from '@/components/Button';
import { Input } from '@/components/Input';
import { StepProgressBar } from '@/components/StepProgressBar';
import { toast } from '@/components/Toast';
import {
    useForwardingConfig,
    useForwardingInstructions,
    usePhoneLookup,
    useRemoveForwarding,
    useSetupForwarding,
    useStartVerification,
} from '@/hooks/use-call-routing';
import { useThemeColors } from '@/hooks/use-theme-colors';
import {
    STEP_PROGRESS,
    canRetryVerification,
    forwardingStepFor,
    isVerificationTimedOut,
    type ForwardingStep,
} from '@/services/call-forwarding-wire';
import { Pressable, Text, View } from '@/tw';
import { HelpText } from './primitives';

/**
 * Call-forwarding setup — the mobile port of apps/web's `CallForwardingSetup`.
 *
 * Same wizard against the same apps/telephony routes, in the same order:
 * lookup → setup → dial the carrier code → verify → poll.
 *
 * **Three deliberate differences from web:**
 *
 * 1. *The server owns the step.* Web mirrors the config into a `WizardStep`
 *    state on mount and then advances it by hand from every handler. Here the
 *    step is `forwardingStepFor(config)` — derived on each render — with a
 *    local override for the two pre-config steps only. A poll response
 *    therefore moves the screen without a setter, which is what removes web's
 *    "advance the state machine in five places" problem.
 * 2. *No tier-select screen while dedicated numbers are off.* Web renders the
 *    choice with the paid card greyed out; a two-option picker with one option
 *    is worse on a handset than no picker, so the step is skipped entirely and
 *    the unavailability is stated in a line of copy. When
 *    `DEDICATED_NUMBERS_ENABLED` flips, the step reappears.
 * 3. *Polling is `refetchInterval`*, not an interval in an effect — see
 *    `use-call-routing.ts`.
 *
 * The carrier steps are read from `GET /users/me/call-forwarding/instructions`
 * — a route added for exactly this screen, because the POST's copy used to be
 * the only one that ever existed and a returning user therefore got no dial
 * codes at all. Setup seeds that cache with what its POST already returned, so
 * the extra request only goes out for a config that predates the visit.
 */
export function CallForwardingSetup() {
    const colors = useThemeColors();

    const [phone, setPhone] = useState('');
    const [error, setError] = useState<string | null>(null);
    /**
     * Only ever `'phone-input'` or `'tier-select'` — the two steps that exist
     * before a config does. Everything else is derived from the server.
     */
    const [preConfigStep, setPreConfigStep] = useState<'phone-input' | 'tier-select' | null>(null);
    /** When the current verification call was placed, for the timeout below. */
    const [verifyStartedAt, setVerifyStartedAt] = useState<number | null>(null);
    const [timedOut, setTimedOut] = useState(false);

    // Polling stops once we've given up: the config would otherwise sit on
    // `verifying` forever and keep the 3-second refetch running for as long as
    // the screen stays open.
    const { data: config, isLoading } = useForwardingConfig({ poll: !timedOut });

    // The dial codes, re-derived server-side from the stored config. Setup seeds
    // this cache with what its POST returned, so the request only actually goes
    // out for a config that already existed when the screen opened.
    const { data: instructions, isLoading: instructionsLoading } = useForwardingInstructions({
        enabled: config != null,
    });

    const lookup = usePhoneLookup();
    const setup = useSetupForwarding();
    const verify = useStartVerification();
    const remove = useRemoveForwarding();

    const serverStep = forwardingStepFor(config ?? null);
    const step: ForwardingStep = config ? serverStep : (preConfigStep ?? 'idle');

    /**
     * Give up once the carrier has had its minute.
     *
     * The verdict reaches us through telephony's SIP callback, so a carrier
     * that silently never forwards leaves the config on `verifying` forever and
     * the poll would spin for as long as the screen is open.
     */
    useEffect(() => {
        if (step !== 'verifying' || verifyStartedAt == null) return;

        const timer = setInterval(() => {
            if (isVerificationTimedOut(verifyStartedAt, Date.now())) {
                setTimedOut(true);
                setVerifyStartedAt(null);
            }
        }, 1_000);

        return () => clearInterval(timer);
    }, [step, verifyStartedAt]);

    /**
     * A verdict landed — stop counting, and say so.
     *
     * Gated on the PREVIOUS step being `verifying`, not merely on the current
     * one being `verified`: without that, every visit to this screen by someone
     * whose forwarding is already working would fire a "verified!" toast about
     * something they did days ago.
     */
    const [prevServerStep, setPrevServerStep] = useState<ForwardingStep | null>(null);
    if (prevServerStep !== serverStep) {
        setPrevServerStep(serverStep);
        if (prevServerStep === 'verifying') {
            if (serverStep === 'verified') {
                setVerifyStartedAt(null);
                setTimedOut(false);
            } else if (serverStep === 'failed') {
                setVerifyStartedAt(null);
            }
        }
    }

    const previousStep = useRef<ForwardingStep | null>(null);
    useEffect(() => {
        const was = previousStep.current;
        previousStep.current = serverStep;
        if (was === 'verifying' && serverStep === 'verified') {
            toast.success('Call forwarding verified!');
        }
    }, [serverStep]);

    const busy =
        lookup.isPending || setup.isPending || verify.isPending || remove.isPending;

    async function onCheckNumber() {
        const e164 = toE164US(phone);
        if (!e164) {
            setError('Enter a 10-digit US phone number.');
            return;
        }

        setError(null);
        try {
            const info = await lookup.mutateAsync(e164);
            // The lookup is advisory — it names the carrier so the steps that
            // follow can be recognised as right or wrong. When dedicated
            // numbers are off there is no choice to make afterwards, so setup
            // runs straight through on the free tier.
            if (DEDICATED_NUMBERS_ENABLED) {
                setPreConfigStep('tier-select');
                return;
            }
            if (info.carrier) toast.message(`Carrier: ${info.carrier}`);
            await onSetup('shared');
        } catch (err) {
            setError(message(err, 'Could not check that number.'));
        }
    }

    async function onSetup(numberKind: NumberKind) {
        const e164 = toE164US(phone);
        if (!e164) {
            setError('Enter a 10-digit US phone number.');
            return;
        }

        setError(null);
        try {
            // The steps land in the instructions cache via the mutation's
            // onSuccess; the config now exists, so the derived step takes over.
            await setup.mutateAsync({ e164, numberKind });
            setPreConfigStep(null);
        } catch (err) {
            setError(message(err, 'Could not set up forwarding.'));
        }
    }

    async function onVerify() {
        setError(null);
        setTimedOut(false);
        try {
            await verify.mutateAsync();
            setVerifyStartedAt(Date.now());
        } catch (err) {
            setError(message(err, 'Could not place the test call.'));
        }
    }

    async function onRemove() {
        setError(null);
        try {
            await remove.mutateAsync();
            setPhone('');
            setPreConfigStep(null);
            setVerifyStartedAt(null);
            setTimedOut(false);
            toast.success('Call forwarding removed.');
        } catch (err) {
            toast.error(message(err, 'Could not remove forwarding.'));
        }
    }

    async function copyNumber(value: string) {
        await Clipboard.setStringAsync(value);
        toast.success('Copied to clipboard');
    }

    if (isLoading) {
        return (
            <View className="flex-row items-center gap-2">
                <ActivityIndicator size="small" color={colors.mutedForeground} />
                <Text className="text-sm text-muted-foreground">Loading…</Text>
            </View>
        );
    }

    return (
        <View className="gap-4">
            {step !== 'idle' && step !== 'verified' ? (
                <View className="h-1">
                    <StepProgressBar value={STEP_PROGRESS[step]} accessibilityLabel="Setup progress" />
                </View>
            ) : null}

            {error ? (
                <View className="flex-row items-start gap-2 rounded-md bg-destructive/10 p-3">
                    <AlertCircle color={colors.destructive} size={16} />
                    <Text className="flex-1 text-sm text-destructive">{error}</Text>
                </View>
            ) : null}

            {step === 'idle' ? (
                <Button
                    variant="outline"
                    size="sm"
                    onPress={() => {
                        setPreConfigStep('phone-input');
                        setError(null);
                    }}
                    icon={<Phone color={colors.foreground} size={16} />}
                >
                    Set up call forwarding
                </Button>
            ) : null}

            {step === 'phone-input' ? (
                <View className="gap-3">
                    <Text className="text-sm text-muted-foreground">
                        Enter the phone number you want to forward to Vox Pop.
                    </Text>
                    <Input
                        accessibilityLabel="Phone number to forward"
                        value={formatPhoneDisplay(phone.replace(/\D/g, ''), '+1')}
                        // Store raw digits, render the mask: the formatter is
                        // the same one the login surfaces use, so a number looks
                        // identical everywhere in the app.
                        onChangeText={(text) => setPhone(text.replace(/\D/g, '').slice(0, 11))}
                        placeholder="(555) 123-4567"
                        keyboardType="phone-pad"
                        leftSlot={<Text className="text-base text-muted-foreground">+1</Text>}
                        testID="forwarding-phone-input"
                    />
                    <View className="flex-row gap-2">
                        <Button size="sm" onPress={() => void onCheckNumber()} isLoading={busy}>
                            Continue
                        </Button>
                        <Button
                            size="sm"
                            variant="ghost"
                            onPress={() => {
                                setPreConfigStep(null);
                                setError(null);
                            }}
                        >
                            Cancel
                        </Button>
                    </View>
                    {!DEDICATED_NUMBERS_ENABLED ? (
                        <HelpText>
                            Uses the shared Vox Pop number, which works with most US carriers.
                            Dedicated numbers are temporarily unavailable.
                        </HelpText>
                    ) : null}
                </View>
            ) : null}

            {/* Only reachable when dedicated numbers are switched back on. */}
            {step === 'tier-select' ? (
                <View className="gap-3">
                    {lookup.data?.carrier ? (
                        <Text className="text-sm text-muted-foreground">
                            Carrier:{' '}
                            <Text className="font-medium text-foreground">
                                {lookup.data.carrier}
                            </Text>
                        </Text>
                    ) : null}

                    <Pressable
                        accessibilityRole="button"
                        className="rounded-xl border border-border p-4 active:bg-muted"
                        onPress={() => void onSetup('shared')}
                    >
                        <Text className="text-sm font-medium text-foreground">Free</Text>
                        <HelpText>
                            Shared number. Works with most US carriers. Requires verification.
                        </HelpText>
                    </Pressable>

                    <Pressable
                        accessibilityRole="button"
                        className="rounded-xl border border-border p-4 active:bg-muted"
                        onPress={() => void onSetup('dedicated')}
                    >
                        <Text className="text-sm font-medium text-foreground">
                            Dedicated number · ~$1.15/mo
                        </Text>
                        <HelpText>Your own Vox Pop number. Works with all carriers.</HelpText>
                    </Pressable>

                    <Button size="sm" variant="ghost" onPress={() => setPreConfigStep('phone-input')}>
                        Back
                    </Button>
                </View>
            ) : null}

            {step === 'instructions' && config ? (
                <View className="gap-3">
                    <Text className="text-sm text-muted-foreground">
                        Forward your calls to this number, then verify the setup.
                    </Text>

                    <NumberRow value={config.voxpopNumber} onCopy={() => void copyNumber(config.voxpopNumber)} />

                    {instructions && instructions.steps.length > 0 ? (
                        <View className="gap-2">
                            {instructions.steps.map((text, i) => (
                                <View key={i} className="flex-row gap-2">
                                    <Text className="text-sm text-muted-foreground">{i + 1}.</Text>
                                    <Text className="flex-1 text-sm text-foreground">{text}</Text>
                                </View>
                            ))}
                        </View>
                    ) : instructionsLoading ? (
                        <View className="flex-row items-center gap-2">
                            <ActivityIndicator size="small" color={colors.mutedForeground} />
                            <Text className="text-sm text-muted-foreground">
                                Loading your carrier&apos;s steps…
                            </Text>
                        </View>
                    ) : (
                        // Only reachable if the instructions read itself failed
                        // — the steps are re-derivable from the config, so the
                        // honest fallback is "we couldn't fetch them", not a
                        // guess at what the user's carrier needs.
                        <HelpText>
                            Couldn&apos;t load your carrier&apos;s dial codes. Forward missed calls
                            to the number above using your carrier&apos;s conditional
                            call-forwarding setting.
                        </HelpText>
                    )}

                    <View className="flex-row gap-2">
                        <Button size="sm" onPress={() => void onVerify()} isLoading={busy}>
                            I&apos;ve done this — verify
                        </Button>
                        <Button size="sm" variant="ghost" onPress={() => void onRemove()} disabled={busy}>
                            Cancel setup
                        </Button>
                    </View>
                </View>
            ) : null}

            {step === 'verifying' && !timedOut ? (
                <View className="flex-row items-center gap-3 rounded-xl border border-primary/20 bg-primary/5 p-4">
                    <ActivityIndicator size="small" color={colors.primary} />
                    <View className="flex-1">
                        <Text className="text-sm font-medium text-foreground">
                            Calling your phone…
                        </Text>
                        <HelpText>
                            Let it ring and forward to Vox Pop. This can take up to 30 seconds.
                        </HelpText>
                    </View>
                </View>
            ) : null}

            {step === 'verifying' && timedOut ? (
                <FailureBlock
                    reason="Verification timed out. Your carrier may not have forwarded the call."
                    canRetry={canRetryVerification(config ?? null)}
                    busy={busy}
                    onRetry={() => void onVerify()}
                    onRemove={() => void onRemove()}
                />
            ) : null}

            {step === 'verified' && config ? (
                <View className="gap-3">
                    <View className="flex-row items-center gap-3 rounded-xl border border-success/20 bg-success/5 p-3">
                        <CheckCircle color={colors.success} size={20} />
                        <View className="flex-1">
                            <Text className="text-sm font-medium text-success">Forwarding active</Text>
                            <Text className="text-xs text-muted-foreground">
                                {formatPhone(config.phoneNumber)} → {formatPhone(config.voxpopNumber)}
                                {config.numberKind === 'dedicated' ? ' (dedicated)' : ''}
                            </Text>
                        </View>
                    </View>
                    <Button
                        size="sm"
                        variant="outline"
                        onPress={() => void onRemove()}
                        disabled={busy}
                        icon={<Trash2 color={colors.destructive} size={14} />}
                        textClassName="text-destructive"
                    >
                        Remove forwarding
                    </Button>
                </View>
            ) : null}

            {step === 'failed' ? (
                <FailureBlock
                    reason={
                        config?.failureReason ||
                        'Your carrier may not support the forwarding header the shared number needs.'
                    }
                    canRetry={canRetryVerification(config ?? null)}
                    busy={busy}
                    onRetry={() => void onVerify()}
                    onRemove={() => void onRemove()}
                />
            ) : null}
        </View>
    );
}

/** A copyable phone number. */
function NumberRow({ value, onCopy }: { value: string; onCopy: () => void }) {
    const colors = useThemeColors();

    return (
        <View className="flex-row items-center gap-2 rounded-md bg-muted p-3">
            <Text className="flex-1 text-sm text-foreground" selectable>
                {formatPhone(value)}
            </Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Copy number" onPress={onCopy}>
                <Copy color={colors.mutedForeground} size={16} />
            </Pressable>
        </View>
    );
}

/**
 * The failed / timed-out block.
 *
 * Retry is hidden rather than disabled once attempts are spent: the server
 * answers a sixth attempt with a 429, and offering a button whose only outcome
 * is an error message is worse than not offering it.
 */
function FailureBlock({
    reason,
    canRetry,
    busy,
    onRetry,
    onRemove,
}: {
    reason: string;
    canRetry: boolean;
    busy: boolean;
    onRetry: () => void;
    onRemove: () => void;
}) {
    const colors = useThemeColors();

    return (
        <View className="gap-3">
            <View className="flex-row items-start gap-3 rounded-xl border border-destructive/20 bg-destructive/5 p-3">
                <AlertCircle color={colors.destructive} size={20} />
                <View className="flex-1">
                    <Text className="text-sm font-medium text-destructive">
                        Verification failed
                    </Text>
                    <Text className="mt-1 text-xs text-muted-foreground">{reason}</Text>
                </View>
            </View>
            <View className="flex-row gap-2">
                {canRetry ? (
                    <Button size="sm" onPress={onRetry} disabled={busy}>
                        Try again
                    </Button>
                ) : null}
                <Button size="sm" variant="ghost" onPress={onRemove} disabled={busy}>
                    {canRetry ? 'Remove' : 'Remove and start over'}
                </Button>
            </View>
        </View>
    );
}

/** Prefer the server's message — a 409/429 says something specific. */
function message(err: unknown, fallback: string): string {
    return err instanceof Error && err.message ? err.message : fallback;
}
