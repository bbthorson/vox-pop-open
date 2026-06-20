import { redirect, notFound } from 'next/navigation';
import { Metadata } from 'next';
import { serverProxy } from '@vox-pop/web-api/server-proxy';
import { PublicProfile } from '@/components/public/PublicProfile';
import { OrgPublicProfile } from '@/components/public/OrgPublicProfile';
import { APP_CONFIG } from '@vox-pop/web-api/config/app';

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
        alternates: {
          types: { 'application/rss+xml': `${APP_CONFIG.BASE_URL}/feeds/@${handle}/rss` },
        },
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
      alternates: {
        types: { 'application/rss+xml': `${APP_CONFIG.BASE_URL}/feeds/@${handle}/rss` },
      },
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

  try {
    const resolution = await serverProxy.feeds.getCachedHandleResolution(handle);

    if (!resolution) {
      notFound();
    }

    if (resolution.type === 'user') {
      // Existing user profile flow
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
        rssSummary={orgData.rssSummary}
      />
    );
  } catch (error) {
    console.error(`Error rendering profile page for handle ${handle}:`, error);
    redirect('/');
  }
}

export const revalidate = 60;
