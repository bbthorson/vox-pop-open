import { requireProfile } from '@/lib/auth/require-profile';
import DeveloperSettings from '@/components/features/user/settings/DeveloperSettings';
import { SettingsSectionShell } from '@/components/features/user/settings/primitives';
import FocusCard from '@/components/layout/FocusCard';
import { getSettingsSection } from 'shared/types/settings';

/**
 * Developers — API keys, moved here from Account. `requireProfile` keeps the
 * same provisioned-user guard as the other sections; the keys themselves load
 * in the browser through `authenticatedApi`, as they did under Account.
 */
export default async function DeveloperSettingsPage() {
  await requireProfile();
  const section = getSettingsSection('developers');

  return (
    <FocusCard size="compact">
      <SettingsSectionShell title={section.label} description={section.blurb}>
        <DeveloperSettings />
      </SettingsSectionShell>
    </FocusCard>
  );
}
