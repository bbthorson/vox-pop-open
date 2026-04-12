import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { getAdminAuth, isUsingEmulator } from '@/lib/firebase/admin';
import { serverProxy } from '@/lib/api/server-proxy';
import { organizationService } from '@/services/organizations';
import { getRedirectPath } from '@/lib/navigation';
import { SESSION_COOKIE_NAME } from '@/lib/constants';
import SettingsForm from '@/components/features/user/SettingsForm';
import FocusCard from '@/components/layout/FocusCard';

export default async function SettingsPage() {
  // The (focus) layout already verified the session cookie exists and is valid.
  // We still need to decode it here to extract the UID for the user data fetch.
  const sessionCookie = (await cookies()).get(SESSION_COOKIE_NAME)?.value;

  let currentUserId: string;
  try {
    const decodedToken = await getAdminAuth().verifySessionCookie(sessionCookie!, !isUsingEmulator());
    currentUserId = decodedToken.uid;
  } catch (error) {
    console.error('Error verifying session cookie:', error);
    return redirect(getRedirectPath(null));
  }

  const [profileUser, userOrgs] = await Promise.all([
    serverProxy.users.getUserDataByUid(currentUserId).catch((error) => {
      console.error('Error fetching user data:', error);
      return null;
    }),
    organizationService.getUserOrganizations(currentUserId).catch(() => []),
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
