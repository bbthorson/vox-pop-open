import {
    settingsItemsFor,
    type SettingsItemDescriptor,
    type SettingsSectionDescriptor,
} from '@vox-pop/shared/types/settings';
import type { ProfileViewSelf } from '@vox-pop/shared/types/views';
import { useRouter } from 'expo-router';
import { CheckCircle, Phone } from 'lucide-react-native';
import React, { useState } from 'react';
import { ActivityIndicator, Switch } from 'react-native';
import { useAuth } from '@/auth/AuthContext';
import { Avatar } from '@/components/Avatar';
import { Button } from '@/components/Button';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { LinkPhoneCard } from '@/components/LinkPhoneCard';
import { SETTINGS_ICONS } from '@/components/settings-icons';
import { toast } from '@/components/Toast';
import { useDeleteAccount, useDisconnectBluesky, useOrganizations } from '@/hooks/use-account';
import { useProfile } from '@/hooks/use-profile';
import { usePushSettings } from '@/hooks/use-push-notifications';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { cn } from '@/lib/cn';
import type { OrganizationItem } from '@/services/account-wire';
import { ScrollView, Text, View } from '@/tw';
import { ComingSoon, HelpText } from './primitives';

/**
 * Account & security — the mobile port of apps/web's `AccountSettings.tsx`,
 * at `/settings/account`.
 *
 * **Rendered from the descriptor list, in descriptor order.** `AccountItem`
 * below switches on `item.id` and every heading is `item.label` / `item.blurb`
 * straight from `@vox-pop/shared/types/settings` — so what this section
 * contains, what the rows are called, and the order they appear in are decided
 * in the registry, once, for both apps. An id with no case here still renders
 * as its descriptor rather than silently vanishing, which is the failure mode a
 * hand-written row list has.
 *
 * **Same product decisions as web, for the same reasons:**
 *
 * - *Phone appears exactly once, as two-factor.* Phone as an inbound call
 *   channel is `/settings/calls` — a different concept on a different screen.
 * - *Deletion sits in its own danger block*, not as the last row of an ordinary
 *   group, so it reads as a different kind of action before it is read at all.
 * - *Sign-out is not here.* It is on the hub footer (`app/settings.tsx`), one
 *   tap from anywhere.
 *
 * **What mobile has that web does not:** a Bluesky *disconnect*. Web renders the
 * linked handle as a read-only fact; here it is unlinkable, which makes it
 * destructive-adjacent — AT Protocol is the primary (and only) sign-in, and the
 * BFF resolves an account by `bluesky.did`. See `BlueskyIdentitySection` for
 * what the confirmation has to say out loud.
 */
export function AccountSettingsScreen({ section }: { section: SettingsSectionDescriptor }) {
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
        // answers 200 for. Both land here because the remedy is the same:
        // there is no account surface to configure yet. Mirrors
        // `ProfileSettingsScreen`.
        return (
            <View className="flex-1 items-center justify-center gap-4 bg-background p-8">
                <Text className="text-center text-muted-foreground">
                    {isError
                        ? "Couldn't load your account."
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

    const items = settingsItemsFor(section, 'mobile');

    return (
        <ScrollView
            className="flex-1 bg-background"
            contentContainerClassName="gap-8 p-4 pb-12"
            // Without this the first tap while the phone field has focus is
            // swallowed dismissing the keyboard, so "Send code" needs two taps.
            keyboardShouldPersistTaps="handled"
        >
            <Text className="text-sm text-muted-foreground">{section.blurb}</Text>

            {items.map((item) => (
                <AccountItem key={item.id} item={item} profile={profile} />
            ))}
        </ScrollView>
    );
}

/**
 * Descriptor id → the control that serves it.
 *
 * `SettingsItemDescriptor.id` is a `string`, not a union, so this cannot be
 * exhaustive by type. The `default` branch is the compensation: a newly
 * registered item shows up as its own label and blurb with an honest marker,
 * rather than being dropped because nobody remembered this file.
 */
function AccountItem({
    item,
    profile,
}: {
    item: SettingsItemDescriptor;
    profile: ProfileViewSelf;
}) {
    switch (item.id) {
        case 'email':
            return <EmailSection item={item} profile={profile} />;
        case 'notifications':
            return <NotificationsSection item={item} />;
        case 'two-factor':
            return <TwoFactorSection item={item} profile={profile} />;
        case 'identity':
            return <BlueskyIdentitySection item={item} profile={profile} />;
        case 'organizations':
            return <OrganizationsSection item={item} />;
        case 'delete-account':
            return <DeleteAccountSection item={item} />;
        default:
            return (
                <AccountSection item={item}>
                    <Card>
                        <View className="flex-row items-center justify-between gap-3">
                            <Text className="flex-1 text-sm text-muted-foreground">
                                Not available in the app yet.
                            </Text>
                            {item.comingSoon ? <ComingSoon /> : <Pill label="On the web" />}
                        </View>
                    </Card>
                </AccountSection>
            );
    }
}

// ---------------------------------------------------------------------------
// Section chrome
// ---------------------------------------------------------------------------

/**
 * One item's heading — icon, label, blurb — with its control below.
 *
 * Deliberately not `SettingsGroup` from `./primitives`: that primitive frames
 * its children in a bordered box, and two of these sections supply their own
 * card (`LinkPhoneCard`) or need a differently-toned one (the danger block), so
 * every child would have to fight a border it did not ask for. Framing is left
 * to {@link Card} instead, which the sections opt into.
 */
function AccountSection({
    item,
    children,
}: {
    item: SettingsItemDescriptor;
    children: React.ReactNode;
}) {
    const colors = useThemeColors();
    const Icon = SETTINGS_ICONS[item.icon];

    return (
        <View className="gap-3">
            <View className="flex-row items-start gap-3">
                {/* lucide takes a colour string, not a className. */}
                <Icon color={colors.mutedForeground} size={18} />
                <View className="min-w-0 flex-1">
                    <Text className="text-sm font-semibold text-foreground">{item.label}</Text>
                    <Text className="mt-0.5 text-xs text-muted-foreground">{item.blurb}</Text>
                </View>
            </View>
            {children}
        </View>
    );
}

/** The framed container a section's control sits in. `danger` matches web's delete block. */
function Card({ children, tone = 'default' }: { children: React.ReactNode; tone?: 'default' | 'danger' }) {
    return (
        <View
            className={cn(
                'gap-3 rounded-xl border p-4',
                tone === 'danger' ? 'border-destructive/30 bg-destructive/5' : 'border-border',
            )}
        >
            {children}
        </View>
    );
}

/**
 * A neutral status marker, shaped like {@link ComingSoon} but saying something
 * else. "Soon" is a claim about the roadmap and belongs only to descriptors
 * with `comingSoon: true`; a capability that exists but is web-only needs its
 * own word rather than borrowing that one.
 */
function Pill({ label }: { label: string }) {
    return (
        <View className="rounded-full bg-muted px-2 py-0.5">
            <Text className="text-xs font-medium text-muted-foreground">{label}</Text>
        </View>
    );
}

// ---------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------

/**
 * Email — read-only here.
 *
 * The value is worth showing (it is the account-recovery address and nothing
 * else surfaces it), but the edit is not built on mobile: the write is
 * `PATCH /users/me { email }`, the same call the profile form already makes, and
 * a second form for one field wants the validation and save-state story that
 * screen has. Showing the address without an affordance is the honest state.
 */
function EmailSection({ item, profile }: { item: SettingsItemDescriptor; profile: ProfileViewSelf }) {
    const email = profile.email?.trim();

    return (
        <AccountSection item={item}>
            <Card>
                <View className="flex-row items-center justify-between gap-3">
                    <Text
                        className={cn('flex-1 text-sm', email ? 'text-foreground' : 'text-muted-foreground')}
                        numberOfLines={1}
                    >
                        {email || 'No email on file'}
                    </Text>
                    <Pill label="On the web" />
                </View>
                <HelpText>Add or change your email from the web dashboard.</HelpText>
            </Card>
        </AccountSection>
    );
}

/**
 * Notifications — the push toggle for this device.
 *
 * **Per-device, not per-account.** The BFF keeps a list of FCM tokens on
 * `users/{uid}/private_data/fcm`, one per device, and this switch adds or
 * removes exactly the row belonging to the phone in your hand. Turning it off
 * here does not silence the web dashboard, and that is the honest model: the
 * thing being enabled is *this device's* ability to be reached.
 *
 * **The switch reads the server, not a local flag.** `token-status` is the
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
function NotificationsSection({ item }: { item: SettingsItemDescriptor }) {
    const colors = useThemeColors();
    const push = usePushSettings();

    return (
        <AccountSection item={item}>
            <Card>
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
            </Card>
        </AccountSection>
    );
}

/**
 * Two-factor — the phone number, and the card that attaches one.
 *
 * `LinkPhoneCard` is reused rather than re-implemented: it already drives
 * `POST /auth/otp/send` then `POST /auth/otp/link`, and `/link` is the one that
 * matters — `/auth/otp/verify` signs you in *as* the number, which for a
 * signed-in user adding a second factor would replace the session they are
 * enriching. Do not swap them.
 *
 * This is the card's only placement. It used to also sit on the settings hub,
 * from when every section below it was a stub and a phone number had nowhere
 * else to be attached; that copy is gone (see `app/settings.tsx`). So this
 * section is the whole path from "AT-Proto-only account, no number" to a linked
 * one — the prerequisite for call forwarding as much as for two-factor.
 */
function TwoFactorSection({ item, profile }: { item: SettingsItemDescriptor; profile: ProfileViewSelf }) {
    const { user } = useAuth();
    const colors = useThemeColors();
    // Mirrors web's precedence: the auth record is fresher than the profile
    // document straight after a link completes.
    const phoneNumber = user?.phoneNumber || profile.phoneNumber;

    return (
        <AccountSection item={item}>
            {phoneNumber ? (
                <Card>
                    <View className="flex-row items-center gap-3">
                        <Phone color={colors.mutedForeground} size={18} />
                        <View className="min-w-0 flex-1">
                            <Text className="text-sm text-foreground">{phoneNumber}</Text>
                            <HelpText>Used when you sign in. Never shown publicly.</HelpText>
                        </View>
                    </View>
                </Card>
            ) : (
                <LinkPhoneCard />
            )}
        </AccountSection>
    );
}

/**
 * Bluesky identity — and the disconnect web does not have.
 *
 * **Why the confirmation says what it says.** AT Protocol is the only way into
 * this app, and the BFF resolves which account you are signing into by querying
 * `bluesky.did` on the user document (`findUserByDid`). `POST /atproto/disconnect`
 * deletes that field. It does *not* revoke this device's session — so the
 * immediate experience is that nothing happens — and it does not touch the
 * PDS-side OAuth grant.
 *
 * Which means the cost is entirely deferred and entirely invisible: you stay
 * signed in, and the next Bluesky sign-in after you sign out finds no account
 * with that DID and starts a *new* one. The old account, its prompts and its
 * replies are still there and no longer reachable. A confirmation that said
 * "are you sure?" would be worse than none — the dialog's whole job is to name
 * that, and to name the escape hatch (reconnect from the web dashboard, which
 * owns the OAuth handshake, while still signed in).
 */
function BlueskyIdentitySection({
    item,
    profile,
}: {
    item: SettingsItemDescriptor;
    profile: ProfileViewSelf;
}) {
    const colors = useThemeColors();
    const disconnect = useDisconnectBluesky();
    const [confirming, setConfirming] = useState(false);

    const handle = profile.bluesky?.handle;

    async function onConfirm() {
        try {
            await disconnect.mutateAsync();
            setConfirming(false);
            toast.success('Bluesky identity disconnected.');
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not disconnect Bluesky.');
        }
    }

    return (
        <AccountSection item={item}>
            <Card>
                {handle ? (
                    <>
                        <View className="flex-row items-center gap-2">
                            <CheckCircle color={colors.success} size={16} />
                            <Text className="flex-1 text-sm text-foreground" numberOfLines={1}>
                                @{handle}
                            </Text>
                        </View>
                        <HelpText>
                            You sign in with Bluesky. Toggle “Show my Bluesky” on your public
                            profile to surface it there.
                        </HelpText>
                        <Button
                            variant="outline"
                            size="sm"
                            onPress={() => setConfirming(true)}
                            testID="settings-disconnect-bluesky-button"
                        >
                            Disconnect
                        </Button>
                    </>
                ) : (
                    // Not an error state: an account provisioned some other way
                    // (a dev sign-in, a phone-first legacy account) has no link.
                    <Text className="text-sm text-muted-foreground">
                        No Bluesky identity is linked to this account. Connect one from the web
                        dashboard.
                    </Text>
                )}
            </Card>

            <ConfirmDialog
                visible={confirming}
                onCancel={() => setConfirming(false)}
                onConfirm={() => void onConfirm()}
                destructive
                isLoading={disconnect.isPending}
                title="Disconnect Bluesky?"
                description={
                    `Bluesky is how you sign in. Unlinking @${handle ?? ''} won't sign you out here, ` +
                    'but signing in with Bluesky after you do sign out would start a brand-new ' +
                    'account — this one, with its prompts and replies, would no longer be reachable. ' +
                    'You can reconnect from the web dashboard while you are still signed in.'
                }
                confirmLabel="Disconnect Bluesky"
                cancelLabel="Keep it linked"
                testID="settings-disconnect-bluesky-dialog"
            />
        </AccountSection>
    );
}

/**
 * Organizations — read-only, matching web.
 *
 * The list is `GET /api/v1/organizations`. Everything that *changes* an org —
 * `POST /organizations`, `PATCH /organizations/{orgId}`,
 * `POST /organizations/{orgId}/invites`,
 * `GET|POST /organizations/{orgId}/members`,
 * `PATCH|DELETE /organizations/{orgId}/members/{userId}` — is a larger slice
 * with a role model behind it and is not built on either client's Account
 * screen. Reading is what this section is for: knowing which teams you are in.
 */
function OrganizationsSection({ item }: { item: SettingsItemDescriptor }) {
    const { data: organizations, isLoading, isError, refetch } = useOrganizations();

    return (
        <AccountSection item={item}>
            <Card>
                {isLoading ? (
                    <ActivityIndicator />
                ) : isError ? (
                    <View className="gap-3">
                        <Text className="text-sm text-muted-foreground">
                            Couldn&apos;t load your organizations.
                        </Text>
                        <Button variant="outline" size="sm" onPress={() => void refetch()}>
                            Try again
                        </Button>
                    </View>
                ) : !organizations || organizations.length === 0 ? (
                    <Text className="text-sm text-muted-foreground">
                        You&apos;re not a member of any organization.
                    </Text>
                ) : (
                    organizations.map((org) => <OrganizationRow key={org.id} org={org} />)
                )}
                <HelpText>
                    Membership shows on team pages, not your personal profile. Manage teams on the
                    web dashboard.
                </HelpText>
            </Card>
        </AccountSection>
    );
}

function OrganizationRow({ org }: { org: OrganizationItem }) {
    return (
        <View className="flex-row items-center gap-3">
            <Avatar uri={org.avatarUrl} name={org.name} size={36} />
            <View className="min-w-0 flex-1">
                <Text className="text-sm font-medium text-foreground" numberOfLines={1}>
                    {org.name}
                </Text>
                <Text className="text-xs text-muted-foreground" numberOfLines={1}>
                    @{org.slug} · {org.role}
                </Text>
            </View>
        </View>
    );
}

/**
 * Delete account — the danger block.
 *
 * `POST /users/me/delete { confirm: true }`. Soft-delete: the account is
 * deactivated, the handle released, and every refresh token revoked; prompts,
 * replies and org memberships are left intact. The copy is web's, unchanged,
 * because it is the accurate description of that behaviour and two clients
 * describing the same write differently is how users learn to distrust both.
 *
 * The session is dead server-side the moment this returns, so the local
 * sign-out is cleanup rather than a second step that could fail meaningfully —
 * hence the explicit replace to `/login` rather than relying on the gate in
 * `app/index.tsx`, which this route never passes back through.
 */
function DeleteAccountSection({ item }: { item: SettingsItemDescriptor }) {
    const { signOut } = useAuth();
    const router = useRouter();
    const remove = useDeleteAccount();
    const [confirming, setConfirming] = useState(false);

    async function onConfirm() {
        try {
            await remove.mutateAsync();
            setConfirming(false);
            toast.success('Account deactivated.');
            await signOut();
            router.replace('/login');
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Failed to delete account.');
        }
    }

    return (
        <AccountSection item={item}>
            <Card tone="danger">
                <Text className="text-sm text-foreground">
                    Deactivates your account and releases your handle. Your prompts and replies stay
                    visible, unlinked from a profile.
                </Text>
                <Button
                    variant="outline"
                    size="sm"
                    onPress={() => setConfirming(true)}
                    className="border-destructive/30"
                    textClassName="text-destructive"
                    testID="settings-delete-account-button"
                >
                    Delete account
                </Button>
                <HelpText>
                    Signing out instead? That&apos;s on the settings home screen.
                </HelpText>
            </Card>

            <ConfirmDialog
                visible={confirming}
                onCancel={() => setConfirming(false)}
                onConfirm={() => void onConfirm()}
                destructive
                isLoading={remove.isPending}
                title="Delete your account?"
                description={
                    'This will deactivate your account and release your handle. Your prompts and ' +
                    'replies will remain visible but will no longer be linked to an active ' +
                    'profile. This action cannot be easily undone.'
                }
                confirmLabel="I understand, delete my account"
                testID="settings-delete-account-dialog"
            />
        </AccountSection>
    );
}
