import {
    settingsItemsFor,
    type SettingsSectionDescriptor,
} from '@vox-pop/shared/types/settings';
import React from 'react';
import { SETTINGS_ICONS } from '@/components/settings-icons';
import { ScrollView, Text, View } from '@/tw';
import { ComingSoon, SettingsRow } from './primitives';

/**
 * A settings section rendered from its descriptor alone — every item's label
 * and blurb, with a "Soon" marker on the unbuilt ones.
 *
 * This is what `/settings/calls` and `/settings/account` show until their real
 * controls land. It is *not* a placeholder in the "TODO: build this" sense: the
 * descriptor list is the actual, agreed contents of the section, so this
 * renders the true information architecture and only the controls are missing.
 * Someone opening Call routing learns what will live there and that nothing is
 * configured yet, rather than meeting an empty screen.
 *
 * Nothing here is interactive. A row that navigates nowhere is the failure mode
 * the hub rows were kept inert to avoid, and the same reasoning applies one
 * level down.
 */
export function SettingsSectionStub({ section }: { section: SettingsSectionDescriptor }) {
    const items = settingsItemsFor(section, 'mobile');

    return (
        <ScrollView className="flex-1 bg-background" contentContainerClassName="gap-6 p-4">
            <Text className="text-sm text-muted-foreground">{section.blurb}</Text>

            <View className="gap-5 rounded-xl border border-border p-4">
                {items.map((item) => (
                    <SettingsRow
                        key={item.id}
                        icon={SETTINGS_ICONS[item.icon]}
                        label={item.label}
                        blurb={item.blurb}
                        muted={item.comingSoon}
                        right={item.comingSoon ? <ComingSoon /> : null}
                    />
                ))}
            </View>

            <Text className="text-xs text-muted-foreground">
                These controls aren&apos;t editable on mobile yet. The ones already built are on
                the web dashboard.
            </Text>
        </ScrollView>
    );
}
