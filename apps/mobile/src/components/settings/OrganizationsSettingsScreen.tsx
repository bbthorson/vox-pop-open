import {
    settingsItemsFor,
    type SettingsItemDescriptor,
    type SettingsSectionDescriptor,
} from '@vox-pop/shared/types/settings';
import React from 'react';
import { ActivityIndicator } from 'react-native';
import { Avatar } from '@/components/Avatar';
import { Button } from '@/components/Button';
import { toast } from '@/components/Toast';
import {
    useAcceptOrgInvite,
    useDeclineOrgInvite,
    useMyOrgInvites,
    useOrganizations,
} from '@/hooks/use-account';
import type { OrganizationItem, OrgInviteItem } from '@/services/account-wire';
import { ScrollView, Text, View } from '@/tw';
import { HelpText, SettingsGroup } from './primitives';

/**
 * Organizations — the mobile rendering of the `organizations` section, at
 * `/settings/organizations`. Shows memberships and pending invitations
 * (accept/decline); full org management lives on the web dashboard.
 */
export function OrganizationsSettingsScreen({ section }: { section: SettingsSectionDescriptor }) {
    const items = settingsItemsFor(section, 'mobile');

    return (
        <ScrollView className="flex-1 bg-background" contentContainerClassName="gap-8 p-4 pb-12">
            <Text className="text-sm text-muted-foreground">{section.blurb}</Text>
            <PendingInvitesGroup />
            {items.map((item) => (
                <OrganizationsItem key={item.id} item={item} />
            ))}
        </ScrollView>
    );
}

function PendingInvitesGroup() {
    const { data: invites } = useMyOrgInvites();
    const accept = useAcceptOrgInvite();
    const decline = useDeclineOrgInvite();

    if (!invites || invites.length === 0) return null;

    return (
        <SettingsGroup
            title="Pending invitations"
            description="Teams that invited your AT Protocol account."
        >
            <View className="gap-3">
                {invites.map((inv: OrgInviteItem) => {
                    const busy = accept.isPending || decline.isPending;
                    return (
                        <View
                            key={inv.id}
                            className="gap-3 rounded-lg border border-border bg-card p-3"
                        >
                            <View className="gap-0.5">
                                <Text className="text-sm font-medium text-foreground" numberOfLines={1}>
                                    {inv.orgName}
                                </Text>
                                <Text className="text-xs text-muted-foreground" numberOfLines={1}>
                                    Role: {inv.role}
                                    {inv.inviterName ? ` · invited by ${inv.inviterName}` : ''}
                                </Text>
                            </View>
                            <View className="flex-row gap-2">
                                <Button
                                    size="sm"
                                    disabled={busy}
                                    onPress={() =>
                                        accept.mutate(
                                            { orgId: inv.orgId, inviteId: inv.id },
                                            {
                                                onSuccess: () => toast.success(`Joined ${inv.orgName}`),
                                                onError: (err) =>
                                                    toast.error(
                                                        err instanceof Error ? err.message : 'Could not accept invite',
                                                    ),
                                            },
                                        )
                                    }
                                >
                                    Accept
                                </Button>
                                <Button
                                    size="sm"
                                    variant="outline"
                                    disabled={busy}
                                    onPress={() =>
                                        decline.mutate(
                                            { orgId: inv.orgId, inviteId: inv.id },
                                            {
                                                onSuccess: () => toast.success(`Declined ${inv.orgName}`),
                                                onError: (err) =>
                                                    toast.error(
                                                        err instanceof Error ? err.message : 'Could not decline invite',
                                                    ),
                                            },
                                        )
                                    }
                                >
                                    Decline
                                </Button>
                            </View>
                        </View>
                    );
                })}
            </View>
        </SettingsGroup>
    );
}

/**
 * Descriptor id → control. The `default` branch keeps a newly registered item
 * visible as its own label and blurb rather than dropped.
 */
function OrganizationsItem({ item }: { item: SettingsItemDescriptor }) {
    switch (item.id) {
        case 'memberships':
            return (
                <SettingsGroup title={item.label} description={item.blurb}>
                    <MembershipList />
                </SettingsGroup>
            );
        default:
            return (
                <SettingsGroup title={item.label} description={item.blurb}>
                    <Text className="text-sm text-muted-foreground">Not available in the app yet.</Text>
                </SettingsGroup>
            );
    }
}

function MembershipList() {
    const { data: organizations, isLoading, isError, refetch } = useOrganizations();

    if (isLoading) return <ActivityIndicator />;

    if (isError) {
        return (
            <View className="gap-3">
                <Text className="text-sm text-muted-foreground">Couldn&apos;t load your organizations.</Text>
                <Button variant="outline" size="sm" onPress={() => void refetch()}>
                    Try again
                </Button>
            </View>
        );
    }

    return (
        <>
            {!organizations || organizations.length === 0 ? (
                <Text className="text-sm text-muted-foreground">
                    You&apos;re not a member of any organization. When a team adds you, it shows up here.
                </Text>
            ) : (
                organizations.map((org) => <OrganizationRow key={org.id} org={org} />)
            )}
            <HelpText>
                Membership shows on team pages, not your personal profile. Manage teams on the web
                dashboard.
            </HelpText>
        </>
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
