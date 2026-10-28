'use client';

import React from 'react';
import Image from 'next/image';
import { Building2 } from 'lucide-react';
import { getSettingsSection, settingsItemsFor, type SettingsItemDescriptor } from 'shared/types/settings';
import { HelpText, SettingsGroup, SettingsRow } from './primitives';

export interface OrgOption {
  id: string;
  name: string;
  slug: string;
  role: string;
  avatarUrl?: string;
}

/**
 * Organizations — at `/settings/organizations`. **Memberships only.**
 *
 * A person's settings say which orgs they belong to and in what role, and
 * nothing more (decided 2026-10-28). Managing an org — creating one, its
 * members, its profile — is that org's own settings, which do not exist yet
 * (`specs/organizations.md` § 11). This screen used to carry those as
 * "Soon" rows under a Creator Pro upsell, which sold a plan for screens that
 * were not built.
 *
 * The hub lists this section only to someone who belongs to an org; the page
 * still renders the empty state for a direct visit.
 */
export default function OrganizationSettings({ organizations }: { organizations: OrgOption[] }) {
  const items = settingsItemsFor(getSettingsSection('organizations'), 'web');

  return (
    <div className="space-y-6">
      {items.map((item) => (
        <SettingsGroup key={item.id} title={item.label} description={item.blurb}>
          <OrganizationItem item={item} organizations={organizations} />
        </SettingsGroup>
      ))}
    </div>
  );
}

/**
 * Descriptor id → control, the same dispatch shape as `AccountItem`. The
 * `default` branch keeps a newly registered item visible as its own row instead
 * of vanishing because nobody added a case here.
 */
function OrganizationItem({ item, organizations }: { item: SettingsItemDescriptor; organizations: OrgOption[] }) {
  switch (item.id) {
    case 'memberships':
      return <MembershipList organizations={organizations} />;
    default:
      return (
        <SettingsRow
          label={item.label}
          blurb={item.blurb}
          right={<span className="text-xs text-muted-foreground">Not here yet</span>}
          muted
        />
      );
  }
}

/**
 * Renders an empty state rather than hiding: "you're in no orgs" is a fact
 * worth stating to someone who followed a link here.
 */
function MembershipList({ organizations }: { organizations: OrgOption[] }) {
  if (organizations.length === 0) {
    return <HelpText>You’re not a member of any organizations. When a team adds you, it shows up here.</HelpText>;
  }

  return (
    <div className="space-y-4">
      {organizations.map((org) => (
        <div key={org.id} className="flex items-center gap-3">
          <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full border border-border bg-secondary">
            {org.avatarUrl ? (
              <Image src={org.avatarUrl} alt={org.name} width={36} height={36} className="rounded-full object-cover" />
            ) : (
              <Building2 className="h-4 w-4 text-muted-foreground" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-foreground">{org.name}</p>
            <p className="text-xs text-muted-foreground">
              @{org.slug} &middot; {org.role}
            </p>
          </div>
        </div>
      ))}
    </div>
  );
}
