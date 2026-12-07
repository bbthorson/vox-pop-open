import { requireProfile } from '@/lib/auth/require-profile';
import WebhookSettings from '@/components/features/user/settings/WebhookSettings';
import { SettingsSectionShell } from '@/components/features/user/settings/primitives';
import FocusCard from '@/components/layout/FocusCard';
import { getSettingsSection } from 'shared/types/settings';

/**
 * Inbound webhooks — BYO phone, PBX, or automation audio push endpoints.
 */
export default async function WebhookSettingsPage() {
  await requireProfile();
  const section = getSettingsSection('webhooks');

  return (
    <FocusCard size="compact">
      <SettingsSectionShell title={section.label} description={section.blurb}>
        <WebhookSettings />
      </SettingsSectionShell>
    </FocusCard>
  );
}
