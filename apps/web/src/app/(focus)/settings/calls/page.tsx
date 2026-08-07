import { requireProfile } from '@/lib/auth/require-profile';
import CallRoutingSettings from '@/components/features/user/settings/CallRoutingSettings';
import { SettingsSectionShell } from '@/components/features/user/settings/primitives';
import FocusCard from '@/components/layout/FocusCard';
import { getSettingsSection } from 'shared/types/settings';

/**
 * Call routing — the telephony inbound channel. The handle is needed server-side
 * to render the derived SIP address (`sip:handle@domain`).
 */
export default async function CallRoutingSettingsPage() {
  const { profile } = await requireProfile();
  const section = getSettingsSection('calls');

  return (
    <FocusCard size="compact">
      <SettingsSectionShell title={section.label} description={section.blurb}>
        <CallRoutingSettings handle={profile.handle || null} />
      </SettingsSectionShell>
    </FocusCard>
  );
}
