import { redirect } from 'next/navigation';

interface PageProps {
  searchParams?: Promise<{ [key: string]: string | string[] | undefined }>;
}

/**
 * Path-form alias for the Prompts tab → canonical `/dashboard?tab=prompts`
 * (the always-present-tab-param convention, #4). Passes through deep-link
 * selection params (`promptId` / `replyId`).
 */
export default async function PromptsRedirect(props: PageProps) {
  const searchParams = await props.searchParams;
  const params = new URLSearchParams({ tab: 'prompts' });

  if (typeof searchParams?.promptId === 'string') {
    params.set('promptId', searchParams.promptId);
  }
  if (typeof searchParams?.replyId === 'string') {
    params.set('replyId', searchParams.replyId);
  }

  redirect(`/dashboard?${params.toString()}`);
}
