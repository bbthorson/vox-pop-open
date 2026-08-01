import { redirect } from 'next/navigation';

interface PageProps {
  searchParams?: Promise<{ [key: string]: string | string[] | undefined }>;
}

/**
 * Legacy path-form alias — the Replies tab was renamed to Inbox. Redirects
 * `/dashboard/replies` to the canonical `/dashboard?tab=inbox` so old
 * bookmarks and shared links keep working; `inbox/page.tsx` is the current
 * path form. Passes through the deep-link selection params (`promptId` /
 * `replyId`).
 */
export default async function RepliesRedirect(props: PageProps) {
  const searchParams = await props.searchParams;
  const params = new URLSearchParams({ tab: 'inbox' });

  if (typeof searchParams?.promptId === 'string') {
    params.set('promptId', searchParams.promptId);
  }
  if (typeof searchParams?.replyId === 'string') {
    params.set('replyId', searchParams.replyId);
  }

  redirect(`/?${params.toString()}`);
}
