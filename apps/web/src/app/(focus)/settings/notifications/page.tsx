import { requireProfile } from '@/lib/auth/require-profile';
import NotificationSettings from '@/components/features/user/settings/NotificationSettings';
import { SettingsSectionShell } from '@/components/features/user/settings/primitives';
import FocusCard from '@/components/layout/FocusCard';
import { getSettingsSection } from 'shared/types/settings';

/**
 * Notifications. Moved out of Account & security, which is about who you are;
 * this is about how Vox Pop reaches you, and it is where preferences will grow.
 */
export default async function NotificationSettingsPage() {
  // Nothing on the screen reads the profile; the call is the provisioned-user
  // guard every section shares (bounces to login/onboard when it's missing).
  await requireProfile();
  const section = getSettingsSection('notifications');

  return (
    <FocusCard size="compact">
      <SettingsSectionShell title={section.label} description={section.blurb}>
        <NotificationSettings />
      </SettingsSectionShell>
    </FocusCard>
  );
}
