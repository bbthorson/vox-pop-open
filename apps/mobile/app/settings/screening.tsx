import { Stack } from 'expo-router';
import React from 'react';
import { ScreeningAllowlistScreen } from '@/components/settings/ScreeningAllowlistScreen';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { View } from '@/tw';

/**
 * `/settings/screening` — a static route beside `[segment]`, which expo-router
 * ranks above the dynamic one. Screening is an *item* inside the Phone & voicemail
 * section (`SETTINGS_SECTIONS`), not a section of its own, so it has no segment
 * for `[segment]` to resolve; Phone & voicemail links here.
 */
export default function ScreeningRoute() {
    const colors = useThemeColors();
    return (
        <View className="flex-1 bg-background">
            <Stack.Screen
                options={{
                    headerShown: true,
                    title: 'Screening allowlist',
                    headerStyle: { backgroundColor: colors.background },
                    headerTintColor: colors.foreground,
                }}
            />
            <ScreeningAllowlistScreen />
        </View>
    );
}
