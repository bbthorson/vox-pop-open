import type { ProfileViewSelf } from '@vox-pop/shared/types/views';
import { useRouter } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, BackHandler } from 'react-native';
import { useAuth } from '@/auth/AuthContext';
import { StepProgressBar } from '@/components/StepProgressBar';
import { toast } from '@/components/Toast';
import {
    useClaimHandle,
    useCompleteOnboarding,
    useSaveOnboardingDetails,
} from '@/hooks/use-onboarding';
import { useHandleAvailability, useProfile } from '@/hooks/use-profile';
import type { FieldErrors } from '@/lib/form-errors';
import {
    buildDetailsPatch,
    canSkipOnboarding,
    previousStep,
    stepProgress,
    toOnboardingDraft,
    validateDetails,
    validateHandle,
    type OnboardingDraft,
    type OnboardingStep,
} from '@/services/onboarding-wire';
import { View } from '@/tw';
import { CallsStep } from './CallsStep';
import { HandleStep } from './HandleStep';
import { ProfileStep } from './ProfileStep';

/**
 * First-run onboarding — the flow itself.
 *
 * Three steps: claim a handle, fill in a name and bio, then learn what the app
 * is for and (optionally) go and switch on the thing that makes it work. The
 * step order and the progress arithmetic live in `services/onboarding-wire.ts`;
 * this file is the state machine and the network edges.
 *
 * **Where this is reached from.** `app/index.tsx` only, via `useOnboardingGate`
 * — which is also why nothing here re-checks whether onboarding is needed. Two
 * components deciding the same thing is how a redirect loop is born; the gate
 * decides, the flow executes, and every exit below marks the device flag so the
 * gate's answer changes before it is asked again.
 */
export function OnboardingFlow() {
    const { user } = useAuth();
    const { data: profile, isPending } = useProfile();

    // The gate already waited for this query, so in the normal path the data is
    // in cache and this never renders. It matters for a cold deep-link into the
    // route and for the refetch after a claim.
    if (isPending) {
        return (
            <View className="flex-1 items-center justify-center bg-background">
                <ActivityIndicator />
            </View>
        );
    }

    // Keyed on the **uid**, not on `profile.id`, which is the key
    // `ProfileSettingsScreen` uses and would be wrong here. An account with no
    // profile document is a state this flow explicitly handles (the BFF answers
    // `GET /users/me` 200/null for it), and claiming a handle is what brings
    // that document into existence — so a `profile.id` key would flip from
    // `undefined` to a real id mid-flow, remount, and throw the user back to
    // step 1 immediately after their first successful action. The uid is
    // constant for as long as this screen can be on-screen at all.
    return <Steps key={user?.uid ?? 'anonymous'} profile={profile ?? null} />;
}

function Steps({ profile }: { profile: ProfileViewSelf | null }) {
    const router = useRouter();
    const claim = useClaimHandle();
    const saveDetails = useSaveOnboardingDetails();
    const completeOnboarding = useCompleteOnboarding();

    const [step, setStep] = useState<OnboardingStep>('handle');
    const [draft, setDraft] = useState<OnboardingDraft>(() => toOnboardingDraft(profile));
    const [handleError, setHandleError] = useState<string | null>(null);
    const [detailErrors, setDetailErrors] = useState<FieldErrors>({});

    // Lifted out of `HandleStep` because the submit path needs the verdict too —
    // a step that renders "taken" while its button happily claims anyway is
    // worse than not showing the verdict at all. Same debounce and same
    // `shouldCheckHandle` gate as the settings form, both from @vox-pop/shared.
    const availability = useHandleAvailability(draft.handle, profile?.handle);

    const canSkip = canSkipOnboarding(profile);

    /**
     * Android hardware back.
     *
     * Without this, back pops the whole flow. The gate reached here with
     * `Redirect`, so depending on the launch there may be nothing underneath —
     * meaning back either exits the app mid-setup or bounces off the gate
     * straight back into step 1. Consuming the event to walk back one step is
     * what the on-screen Back button already does; returning `false` on the
     * first step hands the event to the OS, so leaving remains possible.
     */
    useEffect(() => {
        const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
            const previous = previousStep(step);
            if (!previous) return false;
            setStep(previous);
            return true;
        });
        return () => subscription.remove();
    }, [step]);

    function setField<K extends keyof OnboardingDraft>(key: K, value: OnboardingDraft[K]) {
        setDraft((current) => ({ ...current, [key]: value }));
    }

    /**
     * Leave the flow.
     *
     * The device flag is marked before navigating, and `markOnboardingSeen`
     * never throws, so there is no ordering in which the user ends up back at
     * the gate with the gate still saying "onboarding".
     *
     * `replace` then `push` rather than a single `replace('/settings/calls')`:
     * the flow replaced the entry gate, so a bare replace would leave call
     * settings as the only route in the stack and back would exit the app from
     * a settings screen. Seeding the inbox underneath gives back somewhere
     * sensible to go.
     */
    function exitFlow(destination: 'inbox' | 'calls') {
        completeOnboarding();
        router.replace('/(tabs)/inbox');
        if (destination === 'calls') router.push('/settings/calls');
    }

    async function onClaimHandle() {
        const message = validateHandle(draft.handle);
        if (message) {
            setHandleError(message);
            return;
        }
        setHandleError(null);

        try {
            // Runs even when the value is unchanged from the derived one — the
            // route treats re-claiming your own handle as a no-op success, so
            // this needs no "did it change?" branch. See `services/onboarding.ts`.
            const claimed = await claim.mutateAsync(draft.handle);
            // The server is the authority on the stored value; take what it
            // reports rather than what was typed.
            setField('handle', claimed);
            setStep('profile');
        } catch (err) {
            // `ApiError` carries the server's own message — a 409 on a handle
            // taken between the availability check and the claim says exactly
            // that.
            setHandleError(err instanceof Error ? err.message : 'Could not claim that handle.');
        }
    }

    async function onSaveDetails() {
        const errors = validateDetails(draft);
        if (Object.keys(errors).length > 0) {
            setDetailErrors(errors);
            return;
        }
        setDetailErrors({});

        try {
            await saveDetails.mutateAsync(buildDetailsPatch(draft));
            setStep('calls');
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not save your profile.');
        }
    }

    return (
        <View className="flex-1 bg-background">
            {/* A 1px-tall relative parent for the rail, which positions itself
                absolutely inside it. Placed under the safe-area padding applied
                by the route so it sits below the status bar rather than in it. */}
            <View className="h-1 w-full">
                <StepProgressBar
                    value={stepProgress(step)}
                    accessibilityLabel="Onboarding progress"
                />
            </View>

            {step === 'handle' ? (
                <HandleStep
                    value={draft.handle}
                    onChange={(next) => setField('handle', next)}
                    currentHandle={profile?.handle}
                    availability={availability}
                    error={handleError}
                    isSubmitting={claim.isPending}
                    onNext={() => void onClaimHandle()}
                    onSkip={canSkip ? () => exitFlow('inbox') : undefined}
                />
            ) : step === 'profile' ? (
                <ProfileStep
                    displayName={draft.displayName}
                    bio={draft.bio}
                    onChangeDisplayName={(next) => setField('displayName', next)}
                    onChangeBio={(next) => setField('bio', next)}
                    errors={detailErrors}
                    isSubmitting={saveDetails.isPending}
                    onNext={() => void onSaveDetails()}
                    onBack={() => setStep('handle')}
                />
            ) : (
                <CallsStep
                    onSetUpForwarding={() => exitFlow('calls')}
                    onFinish={() => exitFlow('inbox')}
                />
            )}
        </View>
    );
}
