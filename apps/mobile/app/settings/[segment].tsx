import {
    getSettingsSectionBySegment,
    type SettingsSectionDescriptor,
    type SettingsSectionId,
} from '@vox-pop/shared/types/settings';
import { Stack, useLocalSearchParams } from 'expo-router';
import React from 'react';
import { CallRoutingScreen } from '@/components/settings/CallRoutingScreen';
import { ProfileSettingsScreen } from '@/components/settings/ProfileSettingsScreen';
import { SettingsSectionStub } from '@/components/settings/SettingsSectionStub';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { Text, View } from '@/tw';

/**
 * One settings section — `/settings/profile`, `/settings/calls`,
 * `/settings/account`.
 *
 * **Why one dynamic route rather than three files.** The set of segments is not
 * this app's to decide: it lives in `SETTINGS_SECTIONS`, shared with apps/web so
 * a deep link written for one platform resolves on the other. Three files would
 * be three hand-maintained copies of that list, and a section added to the
 * registry would simply not exist here — silently, since nothing would fail to
 * compile. Resolving the segment against the registry at runtime means the
 * routes ARE the registry, and `SECTION_SCREENS` below is exhaustive by type, so
 * adding a section id without giving it a screen is a compile error.
 *
 * The cost is that an unknown segment resolves rather than 404ing, so this file
 * renders its own not-found state — which is nicer than expo-router's
 * "Unmatched Route" screen anyway.
 */

/**
 * Section id → screen. Exhaustive by type.
 *
 * Account still renders from its descriptor until its controls land; swapping
 * it in is a one-line change here, which is the point of the map.
 */
const SECTION_SCREENS: Record<
    SettingsSectionId,
    (section: SettingsSectionDescriptor) => React.ReactElement
> = {
    profile: () => <ProfileSettingsScreen />,
    calls: (section) => <CallRoutingScreen section={section} />,
    account: (section) => <SettingsSectionStub section={section} />,
};

export default function SettingsSectionScreen() {
    const { segment } = useLocalSearchParams<{ segment: string }>();
    const colors = useThemeColors();
    const section = getSettingsSectionBySegment(segment ?? '');

    /**
     * This route lives OUTSIDE `(tabs)` and the root `Stack` sets
     * `headerShown: false`, so without re-enabling it here the screen renders
     * with no title and no back affordance — recoverable only via the Android
     * hardware back button. Same reason `settings.tsx` and `replies/[id].tsx`
     * do this. Colors come from the palette because react-navigation takes
     * colour strings, not classNames.
     */
    const headerOptions = {
        headerShown: true,
        headerStyle: { backgroundColor: colors.background },
        headerTintColor: colors.foreground,
    } as const;

    if (!section) {
        return (
            <View className="flex-1 bg-background">
                <Stack.Screen options={{ ...headerOptions, title: 'Settings' }} />
                <Text className="p-8 text-center text-muted-foreground">
                    There&apos;s no settings section called “{segment}”.
                </Text>
            </View>
        );
    }

    return (
        <View className="flex-1 bg-background">
            <Stack.Screen options={{ ...headerOptions, title: section.label }} />
            {SECTION_SCREENS[section.id](section)}
        </View>
    );
}
