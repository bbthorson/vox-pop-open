import {
    settingsItemsFor,
    type SettingsSectionDescriptor,
} from '@vox-pop/shared/types/settings';
import { useRouter } from 'expo-router';
import { AlertCircle, CheckCircle, ChevronRight, Voicemail } from 'lucide-react-native';
import React from 'react';
import { SETTINGS_ICONS } from '@/components/settings-icons';
import { SheetPicker, type PickerOption } from '@/components/SheetPicker';
import { useSetDefaultVoicemailPrompt, useVoicemailRouting } from '@/hooks/use-call-routing';
import { useLivePrompt } from '@/hooks/use-prompts';
import { useThemeColors } from '@/hooks/use-theme-colors';
import {
    FOLLOW_LATEST,
    promptIdFromPickerValue,
    resolveVoicemailTarget,
    voicemailPickerOptions,
    voicemailPromptChoices,
    type VoicemailTarget,
} from '@/services/voicemail-wire';
import { Pressable, ScrollView, Text, View } from '@/tw';
import { CallForwardingSetup } from './CallForwardingSetup';
import { KeypadExtensions } from './KeypadExtensions';
import { ComingSoon, Field, SettingsGroup, SettingsRow } from './primitives';

/**
 * Call routing — the telephony inbound channel, at `/settings/calls`.
 *
 * The mobile counterpart to apps/web's `CallRoutingSettings`, rendering the
 * same section from the same descriptor list. Two differences, both from the
 * registry rather than from taste:
 *
 * - **No SIP address.** `platforms: ['web']` — it is a string you paste into a
 *   softphone config, which is not a thing you do on a handset.
 * - **Screening appears here**, as a link to `/settings/screening`:
 *   `platforms: ['mobile']`, because screening is a call-killer feature of the
 *   consumer app rather than a creator-dashboard concern
 *   (`specs/future/mobile-app.md` § 6).
 *
 * Web also leads with a `ChannelsOverview` status strip whose "Configure ›"
 * links anchor down the page. That strip is a navigation aid for a long
 * single-scroll screen; here each channel's real state is already inline a
 * thumb-scroll away, so it would be a second, staler copy of what is directly
 * below it.
 */
export function CallRoutingScreen({ section }: { section: SettingsSectionDescriptor }) {
    const colors = useThemeColors();
    const router = useRouter();
    const items = settingsItemsFor(section, 'mobile');
    const screeningItem = items.find((i) => i.id === 'screening' && !i.comingSoon);

    // Roadmap rows come straight from the registry, so an unbuilt capability
    // shows up on web and mobile with the same wording and is never hand-listed
    // twice.
    const comingSoon = items.filter((i) => i.comingSoon);

    return (
        <ScrollView
            className="flex-1 bg-background"
            contentContainerClassName="gap-6 p-4 pb-12"
            keyboardShouldPersistTaps="handled"
        >
            <Text className="text-sm text-muted-foreground">{section.blurb}</Text>

            <SettingsGroup
                title="Voicemail prompt"
                description="What callers respond to when they reach your inbox by phone."
            >
                <VoicemailPromptStatus />
            </SettingsGroup>

            <SettingsGroup
                title="Keypad menu"
                description="Give a prompt a code callers can dial to answer it directly."
            >
                <KeypadMenuSection />
            </SettingsGroup>

            <SettingsGroup
                title="Call forwarding"
                description="Send missed personal calls to your Vox Pop inbox. Private routing only — your number is never shown publicly."
            >
                <CallForwardingSetup />
            </SettingsGroup>

            {screeningItem ? (
                <SettingsGroup title="Screening" description={screeningItem.blurb}>
                    <Pressable
                        onPress={() => router.push('/settings/screening')}
                        accessibilityRole="button"
                        accessibilityLabel="Open the screening allowlist"
                        testID="open-screening"
                    >
                        <SettingsRow
                            icon={SETTINGS_ICONS[screeningItem.icon]}
                            label={screeningItem.label}
                            right={<ChevronRight size={18} color={colors.mutedForeground} />}
                        />
                    </Pressable>
                </SettingsGroup>
            ) : null}

            {comingSoon.length > 0 ? (
                <SettingsGroup title="On the roadmap" description="Registered but not built yet.">
                    {comingSoon.map((item) => (
                        <SettingsRow
                            key={item.id}
                            icon={SETTINGS_ICONS[item.icon]}
                            label={item.label}
                            blurb={item.blurb}
                            right={<ComingSoon />}
                            muted
                        />
                    ))}
                </SettingsGroup>
            ) : null}
        </ScrollView>
    );
}

/**
 * Which prompt a caller reaches, and the control that changes it.
 *
 * Readout first, picker second, deliberately: the readout is true whether or
 * not anything is pinned, and `resolveVoicemailTarget` mirrors the server's
 * fallback so the prompt named is the prompt telephony would play. The picker
 * is the override, and reads as one.
 */
function VoicemailPromptStatus() {
    const { data: routing } = useVoicemailRouting();
    const { items, isLoading } = useLivePrompt();
    const setDefault = useSetDefaultVoicemailPrompt();

    if (isLoading) {
        return <Text className="text-sm text-muted-foreground">Loading…</Text>;
    }

    const target = resolveVoicemailTarget(routing, items);
    const defaultPromptId = routing?.defaultPromptId ?? null;
    const choices = voicemailPromptChoices(items, defaultPromptId);
    // Built in `voicemail-wire` rather than here: the Prompts tab's greeting
    // card offers the same control, and two screens hand-rolling the list is
    // how the wording drifts apart.
    const options: PickerOption[] = voicemailPickerOptions(items, defaultPromptId);

    return (
        <View className="gap-3">
            <TargetCard target={target} />

            {/* Nothing to pin yet — the picker would offer one inert option. */}
            {choices.length > 0 ? (
                <Field
                    label="Greeting"
                    help={
                        defaultPromptId
                            ? 'Callers hear this prompt until you change it, even after you publish a newer one.'
                            : 'Automatically uses whichever prompt you published most recently — no setup needed.'
                    }
                    error={setDefault.isError ? errorText(setDefault.error) : undefined}
                >
                    <SheetPicker
                        accessibilityLabel="Voicemail greeting prompt"
                        title="Greet callers with"
                        value={defaultPromptId ?? FOLLOW_LATEST}
                        options={options}
                        // The sheet closes on select, so the pending write has
                        // no spinner of its own; the readout above re-renders
                        // from the cache the mutation seeds, which is the
                        // confirmation that matters.
                        onChange={(value) => setDefault.mutate(promptIdFromPickerValue(value))}
                        testID="voicemail-default-picker"
                    />
                </Field>
            ) : null}
        </View>
    );
}

/**
 * The keypad menu, once the prompt list has loaded.
 *
 * Split from the group so the editor never renders against an empty extension
 * map it would read as "no codes assigned" — that would briefly offer to mint a
 * code that is already taken.
 */
function KeypadMenuSection() {
    const { data: routing, isLoading: routingLoading } = useVoicemailRouting();
    const { items, isLoading } = useLivePrompt();

    if (isLoading || routingLoading) {
        return <Text className="text-sm text-muted-foreground">Loading…</Text>;
    }

    return <KeypadExtensions prompts={items} extensions={routing?.extensions ?? {}} />;
}

/** Prefer the server's message — a 403/404 says something specific. */
function errorText(error: unknown): string {
    return error instanceof Error && error.message
        ? error.message
        : 'Could not change your greeting.';
}

function TargetCard({ target }: { target: VoicemailTarget }) {
    const colors = useThemeColors();

    if (target.kind === 'none') {
        return (
            <View className="flex-row items-start gap-3 rounded-lg border border-warning/20 bg-warning/10 p-3">
                <AlertCircle color={colors.warning} size={16} />
                <View className="flex-1">
                    <Text className="text-sm text-warning">No prompt to answer with yet</Text>
                    <Text className="mt-1 text-xs text-warning">
                        Publish a prompt and callers will hear it when they reach your inbox.
                    </Text>
                </View>
            </View>
        );
    }

    // A pin that no longer resolves is worth surfacing: the caller experience
    // silently changed under the user, and nothing else would tell them.
    const isStale = target.kind === 'stale-pin';

    return (
        <View
            className={
                isStale
                    ? 'flex-row items-start gap-3 rounded-lg border border-warning/20 bg-warning/10 p-3'
                    : 'flex-row items-start gap-3 rounded-lg border border-border bg-muted/30 p-3'
            }
        >
            {isStale ? (
                <AlertCircle color={colors.warning} size={16} />
            ) : (
                <CheckCircle color={colors.success} size={16} />
            )}
            <View className="flex-1">
                <Text className="text-sm text-foreground">
                    {target.kind === 'pinned'
                        ? 'Callers respond to your pinned prompt'
                        : isStale
                          ? 'Your pinned prompt is gone — callers get your latest'
                          : 'Callers respond to your latest prompt'}
                </Text>
                <View className="mt-1 flex-row items-center gap-1.5">
                    <Voicemail color={colors.mutedForeground} size={14} />
                    <Text className="flex-1 text-xs text-muted-foreground" numberOfLines={1}>
                        {target.prompt.title}
                    </Text>
                </View>
            </View>
        </View>
    );
}
