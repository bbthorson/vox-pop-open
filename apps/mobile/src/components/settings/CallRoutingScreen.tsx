import {
    settingsItemsFor,
    type SettingsSectionDescriptor,
} from '@vox-pop/shared/types/settings';
import { AlertCircle, CheckCircle, Voicemail } from 'lucide-react-native';
import React from 'react';
import { SETTINGS_ICONS } from '@/components/settings-icons';
import { useVoicemailRouting } from '@/hooks/use-call-routing';
import { useLivePrompt } from '@/hooks/use-prompts';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { resolveVoicemailTarget, type VoicemailTarget } from '@/services/voicemail-wire';
import { ScrollView, Text, View } from '@/tw';
import { CallForwardingSetup } from './CallForwardingSetup';
import { ComingSoon, HelpText, SettingsGroup, SettingsRow } from './primitives';

/**
 * Call routing — the telephony inbound channel, at `/settings/calls`.
 *
 * The mobile counterpart to apps/web's `CallRoutingSettings`, rendering the
 * same section from the same descriptor list. Two differences, both from the
 * registry rather than from taste:
 *
 * - **No SIP address.** `platforms: ['web']` — it is a string you paste into a
 *   softphone config, which is not a thing you do on a handset.
 * - **Screening appears here**, as a roadmap row: `platforms: ['mobile']`,
 *   because screening is a call-killer feature of the consumer app rather than
 *   a creator-dashboard concern (`specs/future/mobile-app.md` § 6).
 *
 * Web also leads with a `ChannelsOverview` status strip whose "Configure ›"
 * links anchor down the page. That strip is a navigation aid for a long
 * single-scroll screen; here each channel's real state is already inline a
 * thumb-scroll away, so it would be a second, staler copy of what is directly
 * below it.
 */
export function CallRoutingScreen({ section }: { section: SettingsSectionDescriptor }) {
    const items = settingsItemsFor(section, 'mobile');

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
                title="Call forwarding"
                description="Send missed personal calls to your Vox Pop inbox. Private routing only — your number is never shown publicly."
            >
                <CallForwardingSetup />
            </SettingsGroup>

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
 * Which prompt a caller actually reaches.
 *
 * There is nothing to configure — pinning a prompt is the `comingSoon` item
 * below — so this is a status readout, and the whole value of it is that it
 * *reads* rather than assumes. `resolveVoicemailTarget` mirrors the server's
 * fallback so the prompt named here is the prompt telephony would play.
 */
function VoicemailPromptStatus() {
    const { data: routing } = useVoicemailRouting();
    const { items, isLoading } = useLivePrompt();

    if (isLoading) {
        return <Text className="text-sm text-muted-foreground">Loading…</Text>;
    }

    const target = resolveVoicemailTarget(routing, items);

    return (
        <View className="gap-3">
            <TargetCard target={target} />
            {target.kind === 'latest' ? (
                <HelpText>
                    Automatically uses whichever prompt you published most recently — no setup
                    needed.
                </HelpText>
            ) : null}
        </View>
    );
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
