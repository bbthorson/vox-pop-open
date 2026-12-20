import {
    PROFILE_LIMITS,
    ProfileFormSchema,
    normalizeHandle,
    type ProfileFormValues,
} from '@vox-pop/shared/types/settings';
import { atprotoName, type ProfileViewSelf } from '@vox-pop/shared/types/views';
import * as ImagePicker from 'expo-image-picker';
import { AlertCircle, Camera, ExternalLink, Link as LinkIcon, X } from 'lucide-react-native';
import React, { useCallback, useState } from 'react';
import { ActivityIndicator, Linking } from 'react-native';
import { Avatar } from '@/components/Avatar';
import { Button, IconButton } from '@/components/Button';
import { HandleStatusIcon } from '@/components/HandleStatusIcon';
import { Input } from '@/components/Input';
import { Textarea } from '@/components/Textarea';
import { toast } from '@/components/Toast';
import { PUBLIC_HOST } from '@/config/app';
import { useHandleAvailability, useProfile, useSaveProfile } from '@/hooks/use-profile';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { fieldErrorsFromZod, errorFor, type FieldErrors } from '@/lib/form-errors';
import { profilePublicUrl } from '@/lib/prompt-share';
import { uploadAvatar } from '@/services/profile';
import {
    buildProfilePatch,
    toProfileFormValues,
    validateAvatarPick,
    type AvatarPick,
} from '@/services/profile-wire';
import { Pressable, ScrollView, Text, View } from '@/tw';
import { Field, HelpText, SettingsGroup } from './primitives';

/**
 * Public profile — the mobile port of apps/web's `ProfileSettings.tsx`.
 *
 * Same fields, same order, same copy, and — the part that matters — the same
 * *rules*: `ProfileFormSchema`, `PROFILE_LIMITS`, `normalizeHandle`,
 * `shouldCheckHandle` and `HANDLE_CHECK_DEBOUNCE_MS` all come from
 * `@vox-pop/shared/types/settings`, so a bio this screen accepts is one the web
 * form accepts and one `PATCH /users/me` accepts. The drift that consolidation
 * was written to kill (a 500-char client bio against a 160-char server limit) is
 * only actually dead if the second client uses it too.
 *
 * **What is deliberately different from web:**
 *
 * - *No react-hook-form.* It registers DOM inputs; there is nothing to register
 *   here. The form is `useState` plus one `safeParse` on submit, with
 *   `fieldErrorsFromZod` standing in for `formState.errors`.
 * - *No live `ProfilePreview`.* Web leads with one because the whole form fits
 *   above the fold beside it. On a handset the preview would push every control
 *   off-screen to re-render a header the user can see on their public page.
 * - *The avatar comes from the OS picker*, not an `<input type="file">`, and
 *   uploads as an RN multipart part (`{ uri, name, type }`) rather than a
 *   `File`. Everything after that — upload first, then pass the returned URL
 *   through `PATCH /users/me` — is the same two-step contract, so an abandoned
 *   form still doesn't half-apply.
 */
export function ProfileSettingsScreen() {
    const { data: profile, isLoading, isError, refetch } = useProfile();

    if (isLoading) {
        return (
            <View className="flex-1 items-center justify-center bg-background">
                <ActivityIndicator />
            </View>
        );
    }

    if (isError || !profile) {
        // A null profile is "signed in, not onboarded" — a real state the BFF
        // answers 200 for. Both cases land here because the remedy is the same:
        // there is nothing to edit yet.
        return (
            <View className="flex-1 items-center justify-center gap-4 bg-background p-8">
                <Text className="text-center text-muted-foreground">
                    {isError
                        ? "Couldn't load your profile."
                        : 'Finish setting up your account on the web dashboard first.'}
                </Text>
                {isError ? (
                    <Button variant="outline" onPress={() => void refetch()}>
                        Try again
                    </Button>
                ) : null}
            </View>
        );
    }

    // Keyed on the profile id so switching accounts rebuilds the form from
    // scratch. Within one account the key is stable, which is what stops a
    // post-save refetch from overwriting edits made while it was in flight.
    return <ProfileForm key={profile.id} profile={profile} />;
}

function ProfileForm({ profile }: { profile: ProfileViewSelf }) {
    const colors = useThemeColors();
    const save = useSaveProfile();

    const [values, setValues] = useState<ProfileFormValues>(() => toProfileFormValues(profile));
    const [errors, setErrors] = useState<FieldErrors>({});
    /** A locally picked image, not yet uploaded. Cleared once a save lands. */
    const [avatarPick, setAvatarPick] = useState<AvatarPick | null>(null);
    const [isUploading, setUploading] = useState(false);

    // Bluesky is the sign-in identity (login is Bluesky-only, PR #642), so it is
    // never "connected" from settings — it is simply present. Since 2026-12-20
    // it is also the handle (§ 7 of specs/future/replier-atproto-identity.md).
    const blueskyHandle = profile.bluesky?.handle;
    /** The atproto handle or DID the account goes by; nothing to edit then. */
    const fixedHandle = atprotoName(profile);
    const handleStatus = useHandleAvailability(values.handle ?? '', profile.handle);
    const isSubmitting = isUploading || save.isPending;

    const setField = useCallback(
        <K extends keyof ProfileFormValues>(key: K, value: ProfileFormValues[K]) => {
            setValues((current) => ({ ...current, [key]: value }));
        },
        [],
    );

    function setLink(index: number, key: 'label' | 'url', value: string) {
        setValues((current) => ({
            ...current,
            links: current.links.map((link, i) => (i === index ? { ...link, [key]: value } : link)),
        }));
    }

    function addLink() {
        setValues((current) => ({ ...current, links: [...current.links, { label: '', url: '' }] }));
    }

    function removeLink(index: number) {
        setValues((current) => ({
            ...current,
            links: current.links.filter((_, i) => i !== index),
        }));
        // Per-row messages are keyed by index, so they point at the wrong row
        // the moment one is removed. Clearing is honest; the next submit
        // re-derives them.
        setErrors({});
    }

    /**
     * Pick an avatar from the photo library.
     *
     * `allowsEditing` with a 1:1 crop because the image is only ever rendered
     * in a circle — cropping here beats letting the picker hand back a 4:3
     * photo whose subject is outside the circle.
     */
    async function pickAvatar() {
        const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (!permission.granted) {
            toast.error('Photo access is off. Enable it in Settings to change your avatar.');
            return;
        }

        const result = await ImagePicker.launchImageLibraryAsync({
            mediaTypes: ['images'],
            allowsEditing: true,
            aspect: [1, 1],
            quality: 0.8,
        });
        if (result.canceled) return;

        const asset = result.assets[0];
        if (!asset) return;

        // Gate on the server's own rules before the upload is spent.
        const check = validateAvatarPick(asset);
        if (!check.ok) {
            toast.error(check.message);
            return;
        }
        setAvatarPick(asset);
    }

    async function onSubmit() {
        const parsed = ProfileFormSchema.safeParse(values);
        if (!parsed.success) {
            setErrors(fieldErrorsFromZod(parsed.error));
            toast.error('Check the highlighted fields.');
            return;
        }
        setErrors({});

        if (handleStatus === 'taken') {
            toast.error('Handle is already taken. Please choose a different one.');
            return;
        }

        try {
            let avatarUrl: string | undefined;
            if (avatarPick) {
                setUploading(true);
                try {
                    avatarUrl = await uploadAvatar(avatarPick);
                } finally {
                    setUploading(false);
                }
            }

            await save.mutateAsync(buildProfilePatch(parsed.data, avatarUrl));
            setAvatarPick(null);
            toast.success('Profile updated!');
        } catch (err) {
            // `ApiError` carries the server's message — a 409 on a handle that
            // was claimed between the availability check and the save says so.
            toast.error(err instanceof Error ? err.message : 'Failed to update profile.');
        }
    }

    const displayAvatar = avatarPick?.uri ?? profile.avatarUrl;
    /** The handle the live page answers on — saved, not the one being typed. */
    const savedHandle = profile.handle || null;

    return (
        <ScrollView
            className="flex-1 bg-background"
            contentContainerClassName="gap-6 p-4 pb-12"
            // Without this, the first tap while a field has focus is swallowed
            // dismissing the keyboard — so "Save" needs two taps.
            keyboardShouldPersistTaps="handled"
        >
            {!savedHandle ? (
                <View className="flex-row items-start gap-3 rounded-lg border border-warning/20 bg-warning/10 p-4">
                    <AlertCircle color={colors.warning} size={20} />
                    <View className="flex-1">
                        <Text className="mb-1 text-sm font-medium text-warning">Set your handle</Text>
                        <Text className="text-sm text-warning">
                            You haven&apos;t set a unique handle yet. Choose one below to create your
                            public profile.
                        </Text>
                    </View>
                </View>
            ) : (
                // The live page, at the SAVED handle (`profile.handle`, not the
                // field being edited), so it never opens a handle that does not
                // exist yet. Mobile has no live preview (see above), which makes
                // this the only way to see the result of an edit.
                <Pressable
                    accessibilityRole="link"
                    accessibilityLabel="View your live public page"
                    testID="profile-view-public-page"
                    className="flex-row items-center justify-between gap-3 rounded-xl border border-border p-4 active:bg-muted"
                    onPress={() => void Linking.openURL(profilePublicUrl(savedHandle))}
                >
                    <View className="min-w-0 flex-1">
                        <Text className="text-sm font-medium text-foreground">View your live page</Text>
                        <Text className="text-xs text-muted-foreground" numberOfLines={1}>
                            {PUBLIC_HOST}/@{savedHandle}
                        </Text>
                    </View>
                    <ExternalLink color={colors.mutedForeground} size={18} />
                </Pressable>
            )}

            <SettingsGroup
                title="Name & handle"
                description="How you appear at the top of your public page."
            >
                <Field label="Photo">
                    <View className="flex-row items-center gap-4">
                        <Pressable
                            accessibilityRole="button"
                            accessibilityLabel="Change profile photo"
                            onPress={() => void pickAvatar()}
                            className="relative"
                        >
                            <Avatar uri={displayAvatar} name={profile.handle} size={64} />
                            {/* The camera badge is the affordance — a bare
                                circle reads as decoration, and there is no
                                hover state here to reveal one on. */}
                            <View className="absolute bottom-0 right-0 rounded-full border border-background bg-secondary p-1.5">
                                <Camera color={colors.secondaryForeground} size={14} />
                            </View>
                        </Pressable>
                        <View className="flex-1">
                            <HelpText>
                                Tap the avatar to upload. Up to 5MB. Visible to everyone.
                            </HelpText>
                            {avatarPick ? (
                                <Text className="mt-1 text-xs text-muted-foreground">
                                    New photo selected — save to apply.
                                </Text>
                            ) : null}
                        </View>
                    </View>
                </Field>

                <Field
                    label="Display name"
                    help="Shown at the top of your public page. Falls back to your @handle when empty."
                    error={errorFor(errors, 'displayName')}
                >
                    <Input
                        accessibilityLabel="Display name"
                        value={values.displayName}
                        onChangeText={(text) => setField('displayName', text)}
                        placeholder="Your name"
                        maxLength={PROFILE_LIMITS.displayNameMaxLength}
                        testID="settings-displayname-input"
                    />
                </Field>

                {fixedHandle ? (
                    <Field
                        label="Handle"
                        help="Your handle is the atproto account you sign in with. Change it where that account lives and your Vox Pop links follow; old links keep working."
                    >
                        <Text className="font-mono text-base text-foreground" testID="settings-handle-atproto">
                            {`@${fixedHandle}`}
                        </Text>
                    </Field>
                ) : (
                    <Field
                        label="Handle"
                        help={`Your public URL is ${PUBLIC_HOST}/@${values.handle || 'yourhandle'}. Lowercase letters, numbers, underscores.`}
                        error={
                            errorFor(errors, 'handle') ??
                            (handleStatus === 'taken' ? 'This handle is already taken.' : undefined)
                        }
                    >
                        <Input
                            accessibilityLabel="Handle"
                            value={values.handle ?? ''}
                            // Normalize per-keystroke so the visible value is always
                            // one the schema accepts, rather than silently rewriting
                            // it on save.
                            onChangeText={(text) => setField('handle', normalizeHandle(text))}
                            placeholder="username"
                            autoCapitalize="none"
                            autoCorrect={false}
                            maxLength={PROFILE_LIMITS.handleMaxLength}
                            testID="settings-handle-input"
                            leftSlot={<Text className="text-base text-muted-foreground">@</Text>}
                            rightSlot={<HandleStatusIcon status={handleStatus} />}
                        />
                        {handleStatus === 'available' && !errorFor(errors, 'handle') ? (
                            <Text className="mt-1 text-xs text-success">Handle is available!</Text>
                        ) : null}
                    </Field>
                )}
            </SettingsGroup>

            <SettingsGroup
                title="Bio & links"
                description="A short blurb plus up to five labelled links."
            >
                <Field
                    label="Bio"
                    help={`${values.bio.length}/${PROFILE_LIMITS.bioMaxLength} characters. Sits under your name on your public page.`}
                    error={errorFor(errors, 'bio')}
                >
                    <Textarea
                        accessibilityLabel="Bio"
                        value={values.bio}
                        onChangeText={(text) => setField('bio', text)}
                        placeholder="A short blurb introducing yourself…"
                        maxLength={PROFILE_LIMITS.bioMaxLength}
                        numberOfLines={3}
                        testID="settings-bio-input"
                    />
                </Field>

                <Field
                    label="Website"
                    help="Optional. Surfaced as a link under your bio."
                    error={errorFor(errors, 'website')}
                >
                    <Input
                        accessibilityLabel="Website"
                        value={values.website}
                        onChangeText={(text) => setField('website', text)}
                        placeholder="https://example.com"
                        autoCapitalize="none"
                        autoCorrect={false}
                        keyboardType="url"
                        testID="settings-website-input"
                    />
                </Field>

                <Field
                    label="Links"
                    help={`Up to ${PROFILE_LIMITS.maxLinks} labelled links (e.g. “Podcast”, “YouTube”).`}
                    error={errorFor(errors, 'links')}
                >
                    <View className="gap-3">
                        {values.links.map((link, index) => {
                            // One message per row: the two fields sit stacked
                            // and a message under each would double the row's
                            // height for what is usually the same mistake.
                            const rowError =
                                errorFor(errors, 'links', index, 'label') ??
                                errorFor(errors, 'links', index, 'url');

                            return (
                                // Index as key: rows have no id, and removal
                                // re-renders the whole list from `values` anyway.
                                <View key={index} className="gap-2">
                                    <View className="flex-row items-center gap-2">
                                        <Input
                                            accessibilityLabel={`Link ${index + 1} label`}
                                            className="flex-1"
                                            value={link.label}
                                            onChangeText={(text) => setLink(index, 'label', text)}
                                            placeholder="Label"
                                            maxLength={PROFILE_LIMITS.linkLabelMaxLength}
                                        />
                                        <IconButton
                                            accessibilityLabel={`Remove link ${index + 1}`}
                                            variant="ghost"
                                            onPress={() => removeLink(index)}
                                            icon={<X color={colors.mutedForeground} size={18} />}
                                        />
                                    </View>
                                    <Input
                                        accessibilityLabel={`Link ${index + 1} URL`}
                                        value={link.url}
                                        onChangeText={(text) => setLink(index, 'url', text)}
                                        placeholder="https://…"
                                        autoCapitalize="none"
                                        autoCorrect={false}
                                        keyboardType="url"
                                    />
                                    {rowError ? (
                                        <Text className="text-xs text-destructive">{rowError}</Text>
                                    ) : null}
                                </View>
                            );
                        })}

                        {values.links.length < PROFILE_LIMITS.maxLinks ? (
                            <Button
                                variant="outline"
                                size="sm"
                                onPress={addLink}
                                icon={<LinkIcon color={colors.foreground} size={14} />}
                            >
                                Add link
                            </Button>
                        ) : null}
                    </View>
                </Field>

                {/* The atproto account you sign in with is always on your
                    public profile (since 2026-12-20); this says so rather than
                    offering a switch. */}
                {blueskyHandle ? (
                    <View className="border-t border-border pt-4" testID="settings-atproto-identity">
                        <Text className="text-sm font-medium text-foreground">Your atproto account</Text>
                        <HelpText>
                            {`@${blueskyHandle}, the account you sign in with, appears under your bio with a link to it.`}
                        </HelpText>
                    </View>
                ) : null}
            </SettingsGroup>

            <Button
                onPress={() => void onSubmit()}
                disabled={handleStatus === 'taken'}
                isLoading={isSubmitting}
                testID="settings-save-button"
            >
                {isSubmitting ? 'Saving…' : 'Save public profile'}
            </Button>
        </ScrollView>
    );
}

