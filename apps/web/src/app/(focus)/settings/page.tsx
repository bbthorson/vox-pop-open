import { redirect } from 'next/navigation';
import { requireSession } from '@/lib/auth/require-session';
import { serverProxy } from '@/lib/api/server-proxy';
import { getRedirectPath } from '@/lib/navigation';
import SettingsForm from '@/components/features/user/SettingsForm';
import FocusCard from '@/components/layout/FocusCard';

export default async function SettingsPage() {
  // The (focus) layout already verified the session cookie exists and is valid.
  // `requireSession` re-checks here to extract the UID for the user data
  // fetch — and crucially, guards against a missing/invalid cookie that
  // would otherwise hit `verifySessionCookie(undefined!)` and throw jose's
  // opaque `ERR_JWS_INVALID` instead of redirecting cleanly to /login.
  const { uid: currentUserId } = await requireSession();

  const [profileUser, userOrgs] = await Promise.all([
    serverProxy.users.getUserDataByUid(currentUserId).catch((error) => {
      console.error('Error fetching user data:', error);
      return null;
    }),
    serverProxy.organizations.getUserOrganizations(currentUserId).catch(() => []),
  ]);

  if (!profileUser) {
    return redirect(getRedirectPath(null));
  }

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
