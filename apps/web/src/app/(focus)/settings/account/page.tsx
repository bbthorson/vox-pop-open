import { serverProxy } from '@vox-pop/bff-client/server-proxy';
import { requireSession } from '@/lib/auth/require-session';
import { requireProfile } from '@/lib/auth/require-profile';
import AccountSettings from '@/components/features/user/settings/AccountSettings';
import { SettingsSectionShell } from '@/components/features/user/settings/primitives';
import FocusCard from '@/components/layout/FocusCard';
import { getSettingsSection } from 'shared/types/settings';

/**
 * Account & security. Organizations are fetched in parallel with the profile —
 * both `requireSession` and `requireProfile` are React-`cache()`-wrapped, so the
 * session is verified exactly once despite the two calls.
 */
export default async function AccountSettingsPage() {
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

  const section = getSettingsSection('account');

  return (
    <FocusCard size="compact">
      <SettingsSectionShell title={section.label} description={section.blurb}>
        <AccountSettings initialData={profile} organizations={orgOptions} />
      </SettingsSectionShell>
    </FocusCard>
  );
}
