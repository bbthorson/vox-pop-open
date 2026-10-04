import { requireProfile } from '@/lib/auth/require-profile';
import AccountSettings from '@/components/features/user/settings/AccountSettings';
import { SettingsSectionShell } from '@/components/features/user/settings/primitives';
import FocusCard from '@/components/layout/FocusCard';
import { getSettingsSection } from 'shared/types/settings';

/**
 * Account & security. Organizations used to be listed here too; they have
 * their own section now, at `/settings/organizations`.
 */
export default async function AccountSettingsPage() {
  const { profile } = await requireProfile();
  const section = getSettingsSection('account');

  return (
    <FocusCard size="compact">
      <SettingsSectionShell title={section.label} description={section.blurb}>
        <AccountSettings initialData={profile} />
      </SettingsSectionShell>
    </FocusCard>
  );
}
