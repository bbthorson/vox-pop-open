import { requireProfile } from '@/lib/auth/require-profile';
import WebCaptureSettings from '@/components/features/user/settings/WebCaptureSettings';
import { SettingsSectionShell } from '@/components/features/user/settings/primitives';
import FocusCard from '@/components/layout/FocusCard';
import { getSettingsSection } from 'shared/types/settings';

/**
 * Web & embed — hosted pages, embeddable recorder snippet, and upcoming widget
 * branding controls.
 */
export default async function WebCaptureSettingsPage() {
  const { profile } = await requireProfile();
  const section = getSettingsSection('web-capture');

  return (
    <FocusCard size="compact">
      <SettingsSectionShell title={section.label} description={section.blurb}>
        <WebCaptureSettings handle={profile.handle ?? null} />
      </SettingsSectionShell>
    </FocusCard>
  );
}
