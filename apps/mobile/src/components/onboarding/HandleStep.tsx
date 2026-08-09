import {
    PROFILE_LIMITS,
    normalizeHandle,
    type HandleAvailability,
} from '@vox-pop/shared/types/settings';
import React from 'react';
import { Button } from '@/components/Button';
import { HandleStatusIcon } from '@/components/HandleStatusIcon';
import { Input } from '@/components/Input';
import { PUBLIC_HOST } from '@/config/app';
import { Text, View } from '@/tw';
import { StepShell } from './StepShell';

/**
 * Step 1 — claim a handle.
 *
 * The mobile counterpart to apps/web's `identity` step, with one difference
 * that comes from how the account was made rather than from taste: **the field
 * arrives pre-filled**. AT-Proto sign-in derives a handle from the Bluesky one
 * and claims it during account creation, so there is always something in the
 * box, and the ask is "keep this or change it" rather than "invent one". The
 * copy says so — a pre-filled field with new-user copy reads as a form that
 * remembered something it shouldn't have.
 *
 * Everything about what a handle *is* comes from `@vox-pop/shared`:
 * `normalizeHandle` on every keystroke, `PROFILE_LIMITS.handleMaxLength` on the
 * field, and the schema check (via `validateHandle`) on submit.
 */
export function HandleStep({
    value,
    onChange,
    currentHandle,
    availability,
    error,
    isSubmitting,
    onNext,
    onSkip,
}: {
    value: string;
    onChange: (next: string) => void;
    /** The handle already on the profile, if any — used only for the copy. */
    currentHandle: string | null | undefined;
    availability: HandleAvailability;
    error: string | null;
    isSubmitting: boolean;
    onNext: () => void;
    /** Present only when the account is already usable — see `canSkipOnboarding`. */
    onSkip?: () => void;
}) {
    const isDerived = Boolean(currentHandle) && value === currentHandle;

    return (
        <StepShell
            title="Claim your handle"
            description={
                currentHandle
                    ? 'This is where people reach you. We started you off with one from your Bluesky handle — keep it or pick your own.'
                    : 'This is where people reach you, and the address your public page lives at.'
            }
            footer={
                <>
                    <Button
                        onPress={onNext}
                        // Not disabled while `availability` is `checking`: the
                        // check is advisory and the server decides on claim, so
                        // blocking here would make a slow network feel like a
                        // broken button. `taken` IS blocked — that one we know.
                        disabled={value.length === 0 || availability === 'taken'}
                        isLoading={isSubmitting}
                        testID="onboarding-handle-next"
                    >
                        {isSubmitting ? 'Claiming…' : 'Continue'}
                    </Button>
                    {onSkip ? (
                        <Button variant="ghost" onPress={onSkip} disabled={isSubmitting}>
                            Skip setup
                        </Button>
                    ) : null}
                </>
            }
        >
            <View className="gap-2">
                <Input
                    accessibilityLabel="Handle"
                    inputSize="focus"
                    value={value}
                    // Normalized per keystroke so the visible value is always
                    // one the schema accepts, rather than a field that silently
                    // rewrites itself on submit.
                    onChangeText={(text) => onChange(normalizeHandle(text))}
                    placeholder="username"
                    autoCapitalize="none"
                    autoCorrect={false}
                    autoFocus={!isDerived}
                    maxLength={PROFILE_LIMITS.handleMaxLength}
                    testID="onboarding-handle-input"
                    leftSlot={<Text className="text-lg text-muted-foreground">@</Text>}
                    rightSlot={<HandleStatusIcon status={availability} />}
                />

                <Text className="text-center text-sm text-muted-foreground">
                    {PUBLIC_HOST}/@
                    <Text className="font-semibold text-foreground">{value || 'username'}</Text>
                </Text>
            </View>

            {error ? (
                <Text className="text-sm text-destructive">{error}</Text>
            ) : availability === 'taken' ? (
                <Text className="text-sm text-destructive">
                    That handle is already taken. Try another.
                </Text>
            ) : availability === 'available' ? (
                <Text className="text-sm text-success">That one&apos;s free.</Text>
            ) : isDerived ? (
                // `shouldCheckHandle` returns false for a handle you already
                // hold, so the availability check is deliberately silent here.
                // Without this line the field looks like it is failing to
                // validate rather than being already yours.
                <Text className="text-sm text-muted-foreground">
                    This one is already yours — continue to keep it.
                </Text>
            ) : null}

            <Text className="text-xs text-muted-foreground">
                Lowercase letters, numbers and underscores, {PROFILE_LIMITS.handleMinLength}–
                {PROFILE_LIMITS.handleMaxLength} characters. You can change it later in Settings.
            </Text>
        </StepShell>
    );
}
