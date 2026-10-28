import {
    settingsItemsFor,
    type SettingsItemDescriptor,
    type SettingsSectionDescriptor,
} from '@vox-pop/shared/types/settings';
import React from 'react';
import { ActivityIndicator, Switch } from 'react-native';
import { Button } from '@/components/Button';
import { usePushSettings } from '@/hooks/use-push-notifications';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { ScrollView, Text, View } from '@/tw';
import { HelpText, SettingsGroup } from './primitives';

/**
 * Notifications — the mobile rendering of the `notifications` section, at
 * `/settings/notifications`.
 *
 * Moved out of Account & security (2026-10-28), on both apps at once: an alert
 * is about how Vox Pop reaches you, not who you are, and this is where
 * per-event preferences will land. Today the section is one item, the push
 * switch for this device.
 */
export function NotificationsSettingsScreen({ section }: { section: SettingsSectionDescriptor }) {
    const items = settingsItemsFor(section, 'mobile');

    return (
        <ScrollView className="flex-1 bg-background" contentContainerClassName="gap-8 p-4 pb-12">
            <Text className="text-sm text-muted-foreground">{section.blurb}</Text>
            {items.map((item) => (
                <NotificationItem key={item.id} item={item} />
            ))}
        </ScrollView>
    );
}

/**
 * Descriptor id → control. The `default` branch keeps a newly registered item
 * visible as its own label and blurb rather than dropped.
 */
function NotificationItem({ item }: { item: SettingsItemDescriptor }) {
    switch (item.id) {
        case 'push':
            return <PushSection item={item} />;
        default:
            return (
                <SettingsGroup title={item.label} description={item.blurb}>
                    <Text className="text-sm text-muted-foreground">Not available in the app yet.</Text>
                </SettingsGroup>
            );
    }
}

/** A neutral status marker, shaped like `ComingSoon` but saying something else. */
function Pill({ label }: { label: string }) {
    return (
        <View className="rounded-full bg-muted px-2 py-0.5">
            <Text className="text-xs font-medium text-muted-foreground">{label}</Text>
        </View>
    );
}

/**
 * Push notifications — the toggle for this device.
 *
 * **Per-device, not per-account.** The BFF keeps a list of push devices
 * (`push_tokens`), one row per device, and this switch adds or removes exactly
 * the row belonging to the phone in your hand. Turning it off
 * here does not silence the web dashboard, and that is the honest model: the
 * thing being enabled is *this device's* ability to be reached.
 *
 * **The switch reads the server, not a local flag.** `device-status` is the
 * source of truth (see `readPushState`), because tokens are pruned server-side
 * when a send fails and a reinstall mints a new one while the old is still
 * listed — a local boolean would confidently report the wrong thing after both.
 *
 * **Off does not revoke the OS permission**, and cannot: no app can rescind its
 * own notification grant. It deregisters the token, which is the part we
 * control. The one state that needs the system settings app is `isBlocked` —
 * the OS has stopped offering its prompt — and that case says so and offers the
 * jump rather than a switch that would silently do nothing.
 */
function PushSection({ item }: { item: SettingsItemDescriptor }) {
    const colors = useThemeColors();
    const push = usePushSettings();

    return (
        <SettingsGroup title={item.label} description={item.blurb}>
            {push.isLoading ? (
                <ActivityIndicator />
            ) : !push.isSupported ? (
                // A simulator, or an emulator image with no Play Services.
                // There is no token to register, so a switch here could
                // only ever fail.
                <View className="flex-row items-center justify-between gap-3">
                    <Text className="flex-1 text-sm text-muted-foreground">
                        This device can&apos;t receive push notifications.
                    </Text>
                    <Pill label="Unavailable" />
                </View>
            ) : push.isBlocked ? (
                <>
                    <Text className="text-sm text-foreground">
                        Notifications are turned off for Vox Pop in your device settings.
                    </Text>
                    <Button
                        variant="outline"
                        size="sm"
                        onPress={push.openSystemSettings}
                        testID="settings-notifications-open-system"
                    >
                        Open device settings
                    </Button>
                </>
            ) : (
                <View className="flex-row items-start gap-3">
                    <Switch
                        accessibilityLabel="Notify me about new voicemails"
                        value={push.isEnabled}
                        onValueChange={(next) => (next ? push.enable() : push.disable())}
                        disabled={push.isBusy}
                        trackColor={{ false: colors.muted, true: colors.primary }}
                        testID="settings-notifications-input"
                    />
                    <View className="flex-1">
                        <Text className="text-sm font-medium text-foreground">
                            Notify me about new voicemails
                        </Text>
                        <HelpText>
                            {push.isEnabled
                                ? 'This device is registered. Tapping a notification opens the voicemail.'
                                : 'Your phone will buzz when someone replies to one of your prompts.'}
                        </HelpText>
                    </View>
                </View>
            )}
            <HelpText>
                This setting is per-device. Turning it off here won&apos;t affect the web
                dashboard or your other phones.
            </HelpText>
        </SettingsGroup>
    );
}
