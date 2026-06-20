import { notFound, redirect } from 'next/navigation';
import { Metadata } from 'next';
import { serverProxy } from '@vox-pop/web-api/server-proxy';
import { PublicPrompt } from '@/components/public/PublicPrompt';
import { APP_CONFIG } from '@vox-pop/web-api/config/app';

interface PublicPromptPageProps {
  params: Promise<{
    handle: string;
    promptId: string;
  }>;
  searchParams: Promise<{ mode?: string }>;
}

/**
 * Origin of the standalone embed SPA (`apps/embed`). When the `?mode=embed`
 * variant of this page renders, we emit a `<link rel="canonical">` pointing
 * at the apps/embed URL — a backcompat hint for existing iframes that
 * doesn't break the in-place renderer, but signals the modern URL to
 * crawlers and embed-fetching tools.
 */
const EMBED_BASE_URL =
  (process.env.NEXT_PUBLIC_EMBED_BASE_URL || 'https://embed.voxpop.phonicfactory.com')
    .replace(/\/$/, '');

export async function generateMetadata({
  params,
  searchParams,
}: PublicPromptPageProps): Promise<Metadata> {
  const { promptId, handle: rawHandle } = await params;
  const { mode } = await searchParams;
  let handle = rawHandle;

  if (handle) {
    handle = decodeURIComponent(handle).toLowerCase().replace(/^@/, '');
  }

  try {
    const [prompt, resolution] = await Promise.all([
      serverProxy.prompts.getCachedPromptData(promptId),
      serverProxy.feeds.getCachedHandleResolution(handle),
    ]);
    if (!prompt) {
      return { title: 'Prompt Not Found | Vox Pop' };
    }
    const displayName = resolution?.type === 'user'
      ? resolution.profile.displayName
      : resolution?.type === 'org'
        ? resolution.org.record.name
        : 'someone';

    const title = `${prompt.record.title} | Vox Pop`;
    const description = prompt.record.description || `Record a voice reply to ${displayName}'s prompt.`;

    const promptUrl = `${APP_CONFIG.BASE_URL}/@${handle}/${promptId}`;
    const oembedUrl = `${APP_CONFIG.BASE_URL}/api/oembed?url=${encodeURIComponent(promptUrl)}&format=json`;

    // When rendered in embed mode, point crawlers + embed-fetchers at the
    // standalone apps/embed URL. Non-embed renders keep the on-domain
    // canonical (i.e. no override — Next.js default canonical handling).
    const canonical =
      mode === 'embed'
        ? `${EMBED_BASE_URL}/@${handle}/${promptId}`
        : undefined;

    return {
      title,
      description,
      openGraph: { title, description, type: 'article' },
      twitter: { card: 'summary_large_image', title, description },
      alternates: {
        canonical,
        types: { 'application/json+oembed': oembedUrl },
      },
    };
  } catch {
    return { title: 'Vox Pop' };
  }
}

export default async function PublicPromptPage({ params, searchParams }: PublicPromptPageProps) {
  const { promptId, handle: rawHandle } = await params;
  const { mode } = await searchParams;
  let handle = rawHandle;

  if (handle) {
    handle = decodeURIComponent(handle).toLowerCase().replace(/^@/, '');
  }

  const [prompt, resolution] = await Promise.all([
    serverProxy.prompts.getCachedPromptData(promptId),
    serverProxy.feeds.getCachedHandleResolution(handle),
  ]);
  if (!resolution) {
    notFound();
  }
  if (!prompt) {
    notFound();
  }

  if (resolution.type === 'user') {
    const user = resolution.profile;

    // Verify the prompt belongs to this user
    if (prompt.record.authorId !== user.id) {
      notFound();
    }

    // Canonicalize URL
    if (user.handle && handle !== user.handle.toLowerCase()) {
      redirect(`/${user.handle}/${promptId}`);
    }

    return <PublicPrompt user={user} prompt={prompt} mode={mode} />;
  }

  // Org handle — verify the prompt belongs to this org
  const org = resolution.org;
  if (prompt.record.orgId !== org.record.id) {
    notFound();
  }

  // For org prompts, the PublicPrompt component needs a user-like profile.
  // Use the prompt's author profile (already hydrated on the prompt view).
  return <PublicPrompt user={prompt.author} prompt={prompt} mode={mode} />;
}

export const revalidate = 60;
