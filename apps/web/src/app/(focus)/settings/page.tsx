import { serverProxy } from '@vox-pop/web-api/server-proxy';
import { requireSession } from '@/lib/auth/require-session';
import { requireProfile } from '@/lib/auth/require-profile';
import SettingsForm from '@/components/features/user/SettingsForm';
import FocusCard from '@/components/layout/FocusCard';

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

  const [{ profile: profileUser }, userOrgs] = await Promise.all([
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

  return (
    <FocusCard
      title="Settings"
      description="Manage your profile and preferences."
      size="compact"
    >
      <SettingsForm initialData={profileUser} organizations={orgOptions} />
    </FocusCard>
  );
}
