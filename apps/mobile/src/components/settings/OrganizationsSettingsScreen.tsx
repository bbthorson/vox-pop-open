import {
    settingsItemsFor,
    type SettingsItemDescriptor,
    type SettingsSectionDescriptor,
} from '@vox-pop/shared/types/settings';
import React from 'react';
import { ActivityIndicator } from 'react-native';
import { Avatar } from '@/components/Avatar';
import { Button } from '@/components/Button';
import { useOrganizations } from '@/hooks/use-account';
import type { OrganizationItem } from '@/services/account-wire';
import { ScrollView, Text, View } from '@/tw';
import { HelpText, SettingsGroup } from './primitives';

/**
 * Organizations — the mobile rendering of the `organizations` section, at
 * `/settings/organizations`. **Memberships only**, matching web.
 *
 * Until 2026-12-04 this list sat inside Account & security on mobile while web
 * gave it a section of its own. Both apps now draw the same hub from
 * `settingsGroupsFor()`, so it is its own section here too, listed on the hub
 * only to someone who belongs to an org.
 *
 * The list is `GET /api/v1/organizations`. Everything that *changes* an org —
 * creating one, its members, invites, its profile — is that org's own settings
 * (`specs/organizations.md` § 11), which are not built on either client.
 */
export function OrganizationsSettingsScreen({ section }: { section: SettingsSectionDescriptor }) {
    const items = settingsItemsFor(section, 'mobile');

    return (
        <ScrollView className="flex-1 bg-background" contentContainerClassName="gap-8 p-4 pb-12">
            <Text className="text-sm text-muted-foreground">{section.blurb}</Text>
            {items.map((item) => (
                <OrganizationsItem key={item.id} item={item} />
            ))}
        </ScrollView>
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
