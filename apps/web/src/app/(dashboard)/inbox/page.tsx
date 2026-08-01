import { redirect } from 'next/navigation';

interface PageProps {
  searchParams?: Promise<{ [key: string]: string | string[] | undefined }>;
}

/**
 * Path-form alias for the Inbox tab. Redirects `/dashboard/inbox` to the
 * canonical `/dashboard?tab=inbox` so every content tab is reachable by both
 * the path and query forms symmetrically (#4). Passes through the deep-link
 * selection params (`promptId` / `replyId`).
 */
export default async function InboxRedirect(props: PageProps) {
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
