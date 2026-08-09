import { settingsSectionsFor, type SettingsSectionDescriptor } from '@vox-pop/shared/types/settings';
import { Stack, useRouter } from 'expo-router';
import { ChevronRight, CloudOff, LogOut } from 'lucide-react-native';
import { useAuth } from '@/auth/AuthContext';
import { Badge } from '@/components/Badge';
import { SETTINGS_ICONS } from '@/components/settings-icons';
import { useStuckWriteCount } from '@/hooks/use-sync';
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
 * The hub is now **nothing but rows and sign-out**. `LinkPhoneCard` used to sit
 * above them, because with AT Protocol as the primary sign-in an account can
 * have no phone number at all and the sections below were inert until one
 * existed (§ 2, § 7). That was a stopgap for a hub whose destinations were
 * stubs: the number's actual home is Account & security, as two-factor, and
 * Call routing explains it as the forwarding prerequisite. Both of those are
 * built, so the card is one tap away in the place it belongs rather than
 * rendered twice, two taps apart, under two different framings.
 *
 * Every row pushes at `/settings/{segment}`, served by
 * `app/settings/[segment].tsx` off the same descriptor list:
 *   - Public profile → built, against BFF PATCH /users/me (shares
 *     `ProfileFormSchema` with apps/web).
 *   - Call routing → built: voicemail-prompt status off BFF /users/me/voicemail
 *     (§ 2.0) and the forwarding setup/verify wizard against apps/telephony
 *     (§ 2.1). Screening (§ 6) is still a roadmap row.
 *   - Account & security → built: Bluesky identity + disconnect
 *     (BFF /atproto/disconnect), two-factor phone, org memberships
 *     (BFF /organizations), and deactivation (BFF /users/me/delete). Also where
 *     an account without a phone number links one.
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

            <View className="overflow-hidden rounded-xl border border-border">
                {sections.map((section) => (
                    <SettingsSectionRow key={section.id} section={section} />
                ))}
                {/* Outside the descriptor list on purpose. `SETTINGS_SECTIONS`
                    is shared with apps/web so a deep link resolves on both, and
                    unsaved local writes are a thing only a local-first client
                    can have — adding a mobile-only id there would put a section
                    in web's exhaustive screen map that web can never render. */}
                <UnsavedChangesRow />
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

/**
 * The way into `/sync`, and the only place a stuck write is visible.
 *
 * Always rendered, not just when something is stuck. A row that appears only on
 * failure is a row nobody knows to look for, and "everything is saved" is
 * information too — this is the screen a user goes to when they suspect an edit
 * did not stick. The count badge is what makes it urgent when it needs to be.
 */
function UnsavedChangesRow() {
    const colors = useThemeColors();
    const router = useRouter();
    const stuckCount = useStuckWriteCount();

    return (
        <Pressable
            accessibilityRole="button"
            accessibilityLabel={
                stuckCount === 0
                    ? 'Unsaved changes, none'
                    : `Unsaved changes, ${stuckCount} waiting`
            }
            className="flex-row items-center gap-4 p-4 active:bg-muted"
            onPress={() => router.push('/sync')}
        >
            <CloudOff color={stuckCount > 0 ? colors.destructive : colors.foreground} size={20} />
            <View className="flex-1">
                <Text className="text-base text-foreground">Unsaved changes</Text>
                <Text className="mt-0.5 text-xs text-muted-foreground">
                    Edits this device made that the server has not accepted.
                </Text>
            </View>
            {stuckCount > 0 && (
                <Badge variant="destructive">{String(stuckCount)}</Badge>
            )}
            <ChevronRight color={colors.mutedForeground} size={20} />
        </Pressable>
    );
}

function SettingsSectionRow({ section }: { section: SettingsSectionDescriptor }) {
    const colors = useThemeColors();
    const router = useRouter();
    const Icon = SETTINGS_ICONS[section.icon];

    return (
        // The segment comes from the descriptor, shared with apps/web, so
        // `/settings/calls` lands on the same section on both platforms. Every
        // segment is served by `app/settings/[segment].tsx`, which resolves it
        // against the same registry — so a row can never point at a route that
        // isn't there.
        <Pressable
            accessibilityRole="button"
            className="flex-row items-center gap-4 p-4 active:bg-muted"
            onPress={() => router.push(`/settings/${section.segment}`)}
        >
            <Icon color={colors.foreground} size={20} />
            <View className="flex-1">
                <Text className="text-base text-foreground">{section.label}</Text>
                <Text className="mt-0.5 text-xs text-muted-foreground">{section.blurb}</Text>
            </View>
            <ChevronRight color={colors.mutedForeground} size={20} />
        </Pressable>
    );
}
