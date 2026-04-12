import { redirect } from 'next/navigation';

interface PageProps {
  searchParams?: Promise<{ [key: string]: string | string[] | undefined }>;
}

/** Redirect legacy /dashboard/prompts URLs to unified /dashboard page */
export default async function PromptsRedirect(props: PageProps) {
  const searchParams = await props.searchParams;
  const params = new URLSearchParams();

  if (typeof searchParams?.promptId === 'string') {
    params.set('promptId', searchParams.promptId);
  }
  if (typeof searchParams?.replyId === 'string') {
    params.set('replyId', searchParams.replyId);
  }

  const qs = params.toString();
  redirect(`/dashboard${qs ? `?${qs}` : ''}`);
}
