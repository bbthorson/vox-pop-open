import type { UserPlan } from '@vox-pop/shared/types/features';
import {
    settingsGroupsFor,
    settingsLock,
    type SettingsGroupWithSections,
    type SettingsSectionDescriptor,
} from '@vox-pop/shared/types/settings';
import { Stack, useRouter } from 'expo-router';
import { ChevronRight, CloudOff, ExternalLink, Lock, LogOut } from 'lucide-react-native';
import { Linking } from 'react-native';
import { useAuth } from '@/auth/AuthContext';
import { Avatar } from '@/components/Avatar';
import { Badge } from '@/components/Badge';
import { SETTINGS_ICONS } from '@/components/settings-icons';
import { useOrganizations } from '@/hooks/use-account';
import { useProfile } from '@/hooks/use-profile';
import { useStuckWriteCount } from '@/hooks/use-sync';
import { profilePublicUrl } from '@/lib/prompt-share';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { cn } from '@/lib/cn';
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
 * **Grouped, with an identity header** (2026-12-04). Rows sit under the
 * registry's groups — You, Calls & replies, Organizations — from
 * `settingsGroupsFor('mobile')`, the same call apps/web's hub makes, so a
 * section's group is decided once. The header is who you are, with the way out
 * to your public page. Organizations is its own section now, on both apps, and
 * listed only to someone who belongs to one.
 *
 * Otherwise the hub is rows and sign-out. `LinkPhoneCard` used to sit
 * above them, because with AT Protocol as the primary sign-in an account can
 * have no phone number at all (§ 2, § 7). Its home is Account, as
 * the account's phone number, so it is one tap away in the place it belongs
 * rather than rendered twice under two different framings.
 *
 * Every row pushes at `/settings/{segment}`, served by
 * `app/settings/[segment].tsx` off the same descriptor list:
 *   - Public profile → against BFF PATCH /users/me (shares `ProfileFormSchema`
 *     with apps/web).
 *   - Phone & voicemail (`calls`) → the forwarding setup/verify wizard against apps/telephony
 *     (§ 2.1), the voicemail prompt off BFF /users/me/voicemail (§ 2.0), the
 *     keypad menu, and the screening allowlist (§ 6). "Answer in the app"
 *     (SIP) is a roadmap row.
 *   - Notifications → the push switch for this device.
 *   - Account → Bluesky identity + disconnect (BFF /atproto/disconnect), the
 *     account's phone number, and deactivation (BFF /users/me/delete).
 *   - Organizations → memberships (BFF /organizations), read-only.
 */
export default function SettingsScreen() {
    const { signOut } = useAuth();
    // lucide takes a `color` string, so icons read the generated palette.
    const colors = useThemeColors();
    const { data: profile } = useProfile();
    // Until the profile loads, assume the free plan: a lock that clears a beat
    // later is better than an unlocked row that turns out to be paid.
    const plan: UserPlan = profile?.tier ?? 'free';
    const { data: organizations, isError: organizationsFailed } = useOrganizations();
    // Listed only to a member, as on web. A failed request keeps the row, so
    // the section's own retry is reachable rather than the row vanishing.
    const showOrganizations = organizationsFailed || (organizations?.length ?? 0) > 0;
    const groups = settingsGroupsFor('mobile')
        .map((group) => ({
            ...group,
            sections: group.sections.filter((s) => s.id !== 'organizations' || showOrganizations),
        }))
        .filter((group) => group.sections.length > 0);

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

            <IdentityHeader />

            {groups.map((group) => (
                <SettingsGroupBlock key={group.id} group={group} plan={plan} />
            ))}

            {/* Outside the descriptor list on purpose. `SETTINGS_SECTIONS`
                is shared with apps/web so a deep link resolves on both, and
                unsaved local writes are a thing only a local-first client
                can have — adding a mobile-only id there would put a section
                in web's exhaustive screen map that web can never render. */}
            <View className="gap-2">
                <GroupHeading label="This device" />
                <View className="overflow-hidden rounded-xl border border-border">
                    <UnsavedChangesRow />
                </View>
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
 * Who you are, at the top of the hub: photo, name, handle, and the way out to
 * your public page. Renders nothing until the profile loads, and leaves the link
 * off without a handle, since there is no public page to open.
 */
function IdentityHeader() {
    const colors = useThemeColors();
    const { data: profile } = useProfile();
    if (!profile) return null;

    const handle = profile.handle || null;
    const displayName = profile.displayName?.trim() || null;
    const name = displayName ?? (handle ? `@${handle}` : 'Your account');

    return (
        <View testID="settings-identity" className="flex-row items-center gap-3">
            <Avatar uri={profile.avatarUrl} name={displayName ?? handle ?? '?'} size={48} />
            <View className="min-w-0 flex-1">
                <Text className="text-base font-semibold text-foreground" numberOfLines={1}>
                    {name}
                </Text>
                {handle && displayName ? (
                    <Text className="text-xs text-muted-foreground" numberOfLines={1}>
                        @{handle}
                    </Text>
                ) : null}
            </View>
            {handle ? (
                <Pressable
                    accessibilityRole="link"
                    accessibilityLabel="Open your public page"
                    testID="settings-public-profile-link"
                    className="flex-row items-center gap-1.5 rounded-full border border-border px-3 py-1.5 active:bg-muted"
                    onPress={() => void Linking.openURL(profilePublicUrl(handle))}
                >
                    <Text className="text-xs font-medium text-foreground">Public page</Text>
                    <ExternalLink color={colors.mutedForeground} size={14} />
                </Pressable>
            ) : null}
        </View>
    );
}

function GroupHeading({ label }: { label: string }) {
    return (
        <Text
            accessibilityRole="header"
            className="px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground"
        >
            {label}
        </Text>
    );
}

function SettingsGroupBlock({ group, plan }: { group: SettingsGroupWithSections; plan: UserPlan }) {
    return (
        <View testID={`settings-group-${group.id}`} className="gap-2">
            <GroupHeading label={group.label} />
            <View className="overflow-hidden rounded-xl border border-border">
                {group.sections.map((section, index) => (
                    <SettingsSectionRow key={section.id} section={section} plan={plan} divided={index > 0} />
                ))}
            </View>
        </View>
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

function SettingsSectionRow({
    section,
    plan,
    divided,
}: {
    section: SettingsSectionDescriptor;
    plan: UserPlan;
    divided: boolean;
}) {
    const colors = useThemeColors();
    const router = useRouter();
    const Icon = SETTINGS_ICONS[section.icon];
    const lock = settingsLock(section, plan);

    return (
        // The segment comes from the descriptor, shared with apps/web, so
        // `/settings/calls` lands on the same section on both platforms. Every
        // segment is served by `app/settings/[segment].tsx`, which resolves it
        // against the same registry — so a row can never point at a route that
        // isn't there.
        <Pressable
            accessibilityRole="button"
            testID={`settings-section-${section.id}`}
            className={cn('flex-row items-center gap-4 p-4 active:bg-muted', divided && 'border-t border-border')}
            onPress={() => router.push(`/settings/${section.segment}`)}
        >
            <Icon color={colors.foreground} size={20} />
            <View className="flex-1">
                <Text className="text-base text-foreground">{section.label}</Text>
                <Text className="mt-0.5 text-xs text-muted-foreground">{section.blurb}</Text>
                {/* The plan this section's feature needs, from the registry's
                    `feature` link — the same note web prints, from the same
                    source, so the two hubs cannot disagree about what is paid. */}
                {lock ? (
                    <View className="mt-1 flex-row items-center gap-1" testID={`settings-lock-${section.id}`}>
                        <Lock color={colors.mutedForeground} size={12} />
                        <Text className="text-xs font-medium text-muted-foreground">{lock.label}</Text>
                    </View>
                ) : null}
            </View>
            <ChevronRight color={colors.mutedForeground} size={20} />
        </Pressable>
    );
}
