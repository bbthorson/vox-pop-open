import { PROFILE_LIMITS } from '@vox-pop/shared/types/settings';
import React from 'react';
import { Button } from '@/components/Button';
import { Input } from '@/components/Input';
import { Textarea } from '@/components/Textarea';
import { errorFor, type FieldErrors } from '@/lib/form-errors';
import { Text, View } from '@/tw';
import { StepShell } from './StepShell';

/**
 * Step 2 — display name and bio.
 *
 * The same two fields apps/web's `profile` step asks for, against the same
 * `ProfileFormSchema` rules (checked in `validateDetails`) and the same
 * `PROFILE_LIMITS` ceilings on the inputs.
 *
 * The display name is pre-filled with the one AT-Proto sign-in derived from the
 * Bluesky handle's first label, which is usually close enough to keep — so the
 * realistic interaction on this step is a glance and a tap, and the bio is the
 * only field most people actually type into.
 *
 * `Continue` is disabled while the name is blank. That is a nudge, not a rule:
 * the shared schema allows an empty display name (settings must be able to
 * clear it), so enforcing it in the schema here would mean this flow rejecting
 * a value the settings form accepts. Web expresses the same nudge the same way.
 */
export function ProfileStep({
    displayName,
    bio,
    onChangeDisplayName,
    onChangeBio,
    errors,
    isSubmitting,
    onNext,
    onBack,
}: {
    displayName: string;
    bio: string;
    onChangeDisplayName: (next: string) => void;
    onChangeBio: (next: string) => void;
    errors: FieldErrors;
    isSubmitting: boolean;
    onNext: () => void;
    onBack: () => void;
}) {
    return (
        <StepShell
            title="Introduce yourself"
            description="This is what someone sees before they leave you a message."
            footer={
                <>
                    <Button
                        onPress={onNext}
                        disabled={displayName.trim().length === 0}
                        isLoading={isSubmitting}
                        testID="onboarding-profile-next"
                    >
                        {isSubmitting ? 'Saving…' : 'Continue'}
                    </Button>
                    <Button variant="ghost" onPress={onBack} disabled={isSubmitting}>
                        Back
                    </Button>
                </>
            }
        >
            <View className="gap-1.5">
                <Text className="text-xs font-medium text-muted-foreground">Display name</Text>
                <Input
                    accessibilityLabel="Display name"
                    inputSize="focus"
                    value={displayName}
                    onChangeText={onChangeDisplayName}
                    placeholder="Your name"
                    maxLength={PROFILE_LIMITS.displayNameMaxLength}
                    autoFocus={displayName.length === 0}
                    testID="onboarding-displayname-input"
                />
                {errorFor(errors, 'displayName') ? (
                    <Text className="text-xs text-destructive">
                        {errorFor(errors, 'displayName')}
                    </Text>
                ) : (
                    <Text className="text-xs text-muted-foreground">
                        Shown at the top of your public page.
                    </Text>
                )}
            </View>

            <View className="gap-1.5">
                <Text className="text-xs font-medium text-muted-foreground">Bio</Text>
                <Textarea
                    accessibilityLabel="Bio"
                    value={bio}
                    onChangeText={onChangeBio}
                    placeholder="A line about who you are and what you want to hear about…"
                    maxLength={PROFILE_LIMITS.bioMaxLength}
                    numberOfLines={3}
                    testID="onboarding-bio-input"
                />
                {errorFor(errors, 'bio') ? (
                    <Text className="text-xs text-destructive">{errorFor(errors, 'bio')}</Text>
                ) : (
                    <Text className="text-xs text-muted-foreground">
                        Optional. {bio.length}/{PROFILE_LIMITS.bioMaxLength} characters.
                    </Text>
                )}
            </View>
        </StepShell>
    );
}
