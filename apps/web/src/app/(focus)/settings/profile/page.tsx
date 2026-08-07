import { requireProfile } from '@/lib/auth/require-profile';
import ProfileSettings from '@/components/features/user/settings/ProfileSettings';
import { SettingsSectionShell } from '@/components/features/user/settings/primitives';
import FocusCard from '@/components/layout/FocusCard';
import { getSettingsSection } from 'shared/types/settings';

/** Public profile settings. Every field on this screen is published. */
export default async function ProfileSettingsPage() {
  const { profile } = await requireProfile();
  const section = getSettingsSection('profile');

  return (
    <FocusCard size="compact">
      <SettingsSectionShell title={section.label} description={section.blurb}>
        <ProfileSettings initialData={profile} />
      </SettingsSectionShell>
    </FocusCard>
  );
}
