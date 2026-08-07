import { settingsSectionsFor, type SettingsSectionDescriptor } from '@vox-pop/shared/types/settings';
import { Stack } from 'expo-router';
import { ChevronRight, LogOut } from 'lucide-react-native';
import { useAuth } from '@/auth/AuthContext';
import { LinkPhoneCard } from '@/components/LinkPhoneCard';
import { SETTINGS_ICONS } from '@/components/settings-icons';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { Pressable, ScrollView, Text, View } from '@/tw';

/**
 * Settings hub — the control surface for the call-killer (spec § 10, Phase 1).
 *
 * Reached from the gear in the tab header rather than from a tab of its own:
 * the tab bar is for the three content surfaces the app is *about* (Inbox,
 * Prompts, Relationships), matching the web dashboard, and settings is a place
 * you visit and leave.
 *
 * The rows are no longer hand-written here. Both apps render
 * `SETTINGS_SECTIONS` from `@vox-pop/shared/types/settings`, so section labels,
 * blurbs, order, and route segments are decided once. apps/web renders the same
 * list as its `/settings` hub — the shapes converged deliberately, because this
 * rows-list hub is the pattern web adopted when its 900-line single-scroll
 * settings page was split up.
 *
 * `LinkPhoneCard` is the one *wired* thing here, and it sits above the rest on
 * purpose: with AT Protocol as the primary sign-in an account can have no phone
 * number, and every section below it is inert until one exists (§ 2, § 7).
 *
 * The section screens themselves are Phase-1 build targets, stubbed now as
 * navigation landmarks (stub-UI-defer-wiring). Each will open a screen wired
 * against a shipped backend:
 *   - Public profile → BFF PATCH /users/me (shares `ProfileFormSchema`).
 *   - Call routing → apps/telephony forwarding setup/verify (§ 2.1),
 *     BFF /users/me/screening (§ 6), voicemail default+extensions (§ 2.0).
 *   - Account & security → BFF /users/me.
 */
export default function SettingsScreen() {
    const { signOut } = useAuth();
    // lucide takes a `color` string, so icons read the generated palette.
    const colors = useThemeColors();
    const sections = settingsSectionsFor('mobile');

    return (
        <ScrollView className="flex-1 bg-background" contentContainerClassName="gap-6 p-4">
            {/* This route lives OUTSIDE `(tabs)` and the root `Stack` sets
                `headerShown: false`, so without re-enabling it here the screen
                renders with no title and no back affordance — recoverable only
                via the Android hardware back button. Same reason `replies/[id]`
                does this. Colors come from the palette because react-navigation
                takes color strings, not classNames. */}
            <Stack.Screen
                options={{
                    headerShown: true,
                    title: 'Settings',
                    headerStyle: { backgroundColor: colors.background },
                    headerTintColor: colors.foreground,
                }}
            />

            <LinkPhoneCard />

            <View className="overflow-hidden rounded-xl border border-border">
                {sections.map((section) => (
                    <SettingsSectionRow key={section.id} section={section} />
                ))}
            </View>

            <Pressable
                accessibilityRole="button"
                className="flex-row items-center gap-2 p-4"
                onPress={() => void signOut()}
            >
                <LogOut color={colors.destructive} size={20} />
                <Text className="text-base font-semibold text-destructive">Sign out</Text>
            </Pressable>
        </ScrollView>
    );
}

function SettingsSectionRow({ section }: { section: SettingsSectionDescriptor }) {
    const colors = useThemeColors();
    const Icon = SETTINGS_ICONS[section.icon];

    return (
        // TODO(phase-6): onPress → `router.push('/settings/' + section.segment)`.
        // Deliberately inert until those screens exist — pushing at a route with
        // no file behind it lands on expo-router's "Unmatched Route" screen,
        // which is worse than a row that visibly does nothing. The segment is
        // already shared with apps/web, so `/settings/calls` will resolve to the
        // same section on both platforms once the screens land.
        <Pressable accessibilityRole="button" className="flex-row items-center gap-4 p-4">
            <Icon color={colors.foreground} size={20} />
            <View className="flex-1">
                <Text className="text-base text-foreground">{section.label}</Text>
                <Text className="mt-0.5 text-xs text-muted-foreground">{section.blurb}</Text>
            </View>
            <ChevronRight color={colors.mutedForeground} size={20} />
        </Pressable>
    );
}
