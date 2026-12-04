import { serverProxy } from '@vox-pop/bff-client/server-proxy';
import { requireSession } from '@/lib/auth/require-session';
import { requireProfile } from '@/lib/auth/require-profile';
import CallRoutingSettings from '@/components/features/user/settings/CallRoutingSettings';
import { SettingsSectionShell } from '@/components/features/user/settings/primitives';
import FocusCard from '@/components/layout/FocusCard';
import { getSettingsSection } from 'shared/types/settings';
import type { VoicemailPromptCandidate } from 'shared/types/voicemail';

/**
 * Phone & voicemail (formerly "Call routing") — the telephony inbound channel.
 *
 * The profile supplies the tier (forwarding is Creator Pro, so a free account
 * is told up front), and the prompt list populates the voicemail-greeting
 * picker. Both `requireSession` and `requireProfile` are React-`cache()`-wrapped,
 * so the session is verified exactly once despite the two calls.
 *
 * The prompt fetch is `.catch(() => [])` for the same reason the organizations
 * page's is: a settings screen that cannot list prompts should still render
 * call forwarding. An empty list collapses the picker rather than the page.
 */
export default async function CallRoutingSettingsPage() {
  const { uid: currentUserId } = await requireSession();

  const [{ profile }, prompts] = await Promise.all([
    requireProfile(),
    serverProxy.prompts.getPromptsForUser(currentUserId).catch(() => []),
  ]);

  /**
   * Project onto the shape the shared voicemail rules read. `deleted` prompts
   * are dropped rather than mapped: the candidate type has no such state,
   * because a soft-deleted prompt is not a greeting anyone can choose.
   */
  const promptOptions: VoicemailPromptCandidate[] = prompts
    .filter((p) => p.record.status !== 'deleted')
    .map((p) => ({
      id: p.record.id,
      title: p.record.title,
      status: p.record.status === 'archived' ? ('archived' as const) : ('live' as const),
      createdAt: p.record.createdAt.getTime(),
    }));

  const section = getSettingsSection('calls');

  return (
    <FocusCard size="compact">
      <SettingsSectionShell title={section.label} description={section.blurb}>
        <CallRoutingSettings isCreatorPro={profile.tier === 'creator_pro'} prompts={promptOptions} />
      </SettingsSectionShell>
    </FocusCard>
  );
}
