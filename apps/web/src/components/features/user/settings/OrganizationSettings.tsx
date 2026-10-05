'use client';

import React from 'react';
import Image from 'next/image';
import { Building2 } from 'lucide-react';
import {
  getSettingsSection,
  settingsItemsFor,
  type SettingsItemDescriptor,
} from 'shared/types/settings';
import { FeatureUpsell } from '@/components/features/billing/FeatureUpsell';
import { ComingSoonBadge, HelpText, SETTINGS_ICONS, SettingsGroup, SettingsRow } from './primitives';

export interface OrgOption {
  id: string;
  name: string;
  slug: string;
  role: string;
  avatarUrl?: string;
}

/**
 * Organizations — at `/settings/organizations`. **A stub.**
 *
 * Orgs are not in launch scope. The container works (CRUD, members, invites and
 * roles all have routes in `rest/organizations.ts`), but nothing is scoped by
 * an org yet and there is no UI that changes one (`specs/organizations.md`
 * § 2). This screen gives that UI a home: the memberships list is real, and
 * every management item is registered `comingSoon` in `SETTINGS_SECTIONS`, so
 * it renders muted with a "Soon" badge until its screen exists.
 *
 * The page is listed for everyone but only active on Creator Pro, or for
 * someone already in an org (`organizations-access.ts`). Locked, it leads with
 * the shared `FeatureUpsell` and hides the memberships list, which is empty for
 * anyone it would be hidden from anyway.
 *
 * Building one of those screens means flipping its descriptor to
 * `comingSoon: false` and adding a `case` in `OrganizationItem`. Creating an org
 * also owes the `organizations.create` gate in `docs/features.yaml`.
 */
export default function OrganizationSettings({
  organizations,
  unlocked,
}: {
  organizations: OrgOption[];
  /** Creator Pro, or already in an org — `organizationsUnlocked()`. */
  unlocked: boolean;
}) {
  const items = settingsItemsFor(getSettingsSection('organizations'), 'web');
  const built = items.filter((i) => !i.comingSoon);
  const planned = items.filter((i) => i.comingSoon);

  return (
    <div className="space-y-6">
      {/* Locked: the shared upsell leads, and the rest of the page stays
          visible but inactive, so a free account can see what it would get. */}
      {!unlocked && <FeatureUpsell feature="organizations.create" />}

      {unlocked && built.map((item) => (
        <SettingsGroup key={item.id} title={item.label} description={item.blurb}>
          <OrganizationItem item={item} organizations={organizations} />
        </SettingsGroup>
      ))}

      {planned.length > 0 && (
        <SettingsGroup
          title="Managing a team"
          description={unlocked ? 'On the way. Teams aren’t open to everyone yet.' : 'Included with Creator Pro.'}
        >
          {planned.map((item) => (
            <SettingsRow
              key={item.id}
              icon={SETTINGS_ICONS[item.icon]}
              label={item.label}
              blurb={item.blurb}
              right={<ComingSoonBadge />}
              muted
            />
          ))}
        </SettingsGroup>
      )}
    </div>
  );
}

/**
 * Descriptor id → control, the same dispatch shape as `AccountItem`. The
 * `default` branch keeps a newly built item visible as its own row instead of
 * vanishing because nobody added a case here.
 */
function OrganizationItem({
  item,
  organizations,
}: {
  item: SettingsItemDescriptor;
  organizations: OrgOption[];
}) {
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
 * Moved from Account & security. It renders an empty state rather than hiding:
 * "you're in no orgs" is a fact worth stating, and a registered item that
 * renders nothing looks like one that got dropped.
 */
function MembershipList({ organizations }: { organizations: OrgOption[] }) {
  if (organizations.length === 0) {
    return <HelpText>You’re not a member of any organizations yet.</HelpText>;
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
