import { serverProxy } from '@vox-pop/bff-client/server-proxy';
import { requireSession } from '@/lib/auth/require-session';
import { requireProfile } from '@/lib/auth/require-profile';
import SettingsHub from '@/components/features/user/settings/SettingsHub';
import FocusCard from '@/components/layout/FocusCard';
import { organizationsUnlocked } from '@/components/features/user/settings/organizations-access';

/**
 * Settings hub — the list of sections, replacing the single stacked scroll that
 * held every group at once. Each section is its own route under
 * `/settings/{segment}`, with segments declared in `shared/types/settings` so
 * `apps/mobile` routes to the same paths.
 */
export default async function SettingsPage() {
  // Settings needs a fully provisioned user, so it shares the session+profile
  // guard with the (dashboard) layout via `requireProfile` (verifies the
  // session, loads the profile, and bounces to login/onboard if it's missing).
  //
  // The verified UID comes from `requireSession` so the profile and the user's
  // organizations can be fetched in parallel rather than waterfalling. Both
  // `requireSession` and `requireProfile` are React-`cache()`-wrapped, so the
  // session is verified exactly once despite the two calls.
  const { uid: currentUserId } = await requireSession();

  const [{ profile }, userOrgs] = await Promise.all([
    requireProfile(),
    serverProxy.organizations.getUserOrganizations(currentUserId).catch(() => []),
  ]);

  return (
    // No `title`/`description` here: the heading is `SettingsPageHeading`,
    // inside the hub, so it matches the section pages instead of FocusCard's
    // centered display treatment.
    <FocusCard size="compact">
      <SettingsHub
        handle={profile.handle || null}
        organizationCount={userOrgs.length}
        organizationsUnlocked={organizationsUnlocked(profile.tier, userOrgs.length)}
      />
    </FocusCard>
  );
}
