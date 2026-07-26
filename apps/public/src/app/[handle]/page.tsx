import { notFound } from 'next/navigation';
import { Metadata } from 'next';
import { serverProxy } from '@vox-pop/web-api/server-proxy';
import { PublicProfile } from '@/components/public/PublicProfile';
import { OrgPublicProfile } from '@/components/public/OrgPublicProfile';

interface UserProfilePageProps {
  params: Promise<{
    handle: string;
  }>;
}

export async function generateMetadata({ params }: UserProfilePageProps): Promise<Metadata> {
  let { handle } = await params;

  if (handle) {
    handle = decodeURIComponent(handle).toLowerCase().replace(/^@/, '');
  }

  try {
    const resolution = await serverProxy.feeds.getCachedHandleResolution(handle);

    if (!resolution) {
      return { title: 'Not Found | Vox Pop' };
    }

    if (resolution.type === 'user') {
      const { profile } = resolution;
      const title = `@${profile.handle} | Vox Pop`;
      const description = profile.bio || `Check out ${profile.displayName || '@' + profile.handle}'s audio prompts on Vox Pop.`;

      return {
        title,
        description,
        openGraph: { title, description, type: 'profile' },
        twitter: { card: 'summary_large_image', title, description },
      };
    }

    // Org
    const { org } = resolution;
    const title = `${org.record.name} | Vox Pop`;
    const description = org.record.description || `${org.record.name} on Vox Pop.`;

    return {
      title,
      description,
      openGraph: { title, description, type: 'website' },
      twitter: { card: 'summary_large_image', title, description },
    };
  } catch {
    return { title: 'Vox Pop' };
  }
}

export default async function UserProfilePage({ params }: UserProfilePageProps) {
  let { handle } = await params;

  if (handle) {
    handle = decodeURIComponent(handle).toLowerCase().replace(/^@/, '');
  }

  // Data fetching is the only thing inside the try. `notFound()` works by
  // THROWING a Next control-flow signal, so calling it from inside a try whose
  // catch swallowed everything (the previous shape) meant no unknown handle
  // ever reached not-found.tsx: it was caught and turned into `redirect('/')`,
  // which lands on a root this app has no page for. The visitor lost the URL
  // they typed, crawlers saw 307→404 instead of a clean 404, and a genuine BFF
  // failure rendered "profile not found" instead of error.tsx — so the styled
  // error boundary (which reports to Error Reporting) was unreachable here.
  //
  // Now: resolve inside, decide outside. A thrown backend error propagates to
  // error.tsx; a resolved-but-missing profile falls through to notFound().
  const resolution = await serverProxy.feeds.getCachedHandleResolution(handle);

  if (!resolution) {
    notFound();
  }

  if (resolution.type === 'user') {
    const profileData = await serverProxy.feeds.getCachedUserProfileData(handle);

    if (!profileData || !profileData.profileUser) {
      notFound();
    }

    const { profileUser, allPromptsWithReplies } = profileData;
    const activePrompts = allPromptsWithReplies.filter(
      (prompt) => prompt.record.status === 'live'
    );

    return <PublicProfile user={profileUser} prompts={activePrompts} />;
  }

  // Org profile flow
  const orgData = await serverProxy.feeds.getCachedOrgProfileData(handle);

  if (!orgData) {
    notFound();
  }

  return (
    <OrgPublicProfile
      org={orgData.org}
      prompts={orgData.prompts}
    />
  );
}

export const revalidate = 60;
