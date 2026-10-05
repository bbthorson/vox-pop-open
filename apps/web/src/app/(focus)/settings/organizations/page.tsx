import { serverProxy } from '@vox-pop/bff-client/server-proxy';
import { requireSession } from '@/lib/auth/require-session';
import { requireProfile } from '@/lib/auth/require-profile';
import OrganizationSettings from '@/components/features/user/settings/OrganizationSettings';
import { SettingsSectionShell } from '@/components/features/user/settings/primitives';
import FocusCard from '@/components/layout/FocusCard';
import { organizationsUnlocked } from '@/components/features/user/settings/organizations-access';
import { getSettingsSection } from 'shared/types/settings';

/**
 * Organizations — a stub until teams launch; see `OrganizationSettings`.
 * Locked to Creator Pro unless the viewer already belongs to an org.
 *
 * `requireProfile` keeps the same provisioned-user guard as the other sections.
 * The org fetch is `.catch(() => [])` for the reason the other sections give:
 * a failed list should render the empty state, not take the page down.
 */
export default async function OrganizationSettingsPage() {
  const { uid: currentUserId } = await requireSession();

  const [{ profile }, userOrgs] = await Promise.all([
    requireProfile(),
    serverProxy.organizations.getUserOrganizations(currentUserId).catch(() => []),
  ]);

  const orgOptions = userOrgs.map((o) => ({
    id: o.record.id,
    name: o.record.name,
    slug: o.record.slug,
    role: o.currentUserRole || 'member',
    avatarUrl: o.record.avatarUrl,
  }));

  const section = getSettingsSection('organizations');

  return (
    <FocusCard size="compact">
      <SettingsSectionShell title={section.label} description={section.blurb}>
        <OrganizationSettings
          organizations={orgOptions}
          unlocked={organizationsUnlocked(profile.tier, orgOptions.length)}
        />
      </SettingsSectionShell>
    </FocusCard>
  );
}
