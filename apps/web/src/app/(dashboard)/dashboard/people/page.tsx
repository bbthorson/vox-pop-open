import { redirect } from 'next/navigation';

interface PageProps {
  searchParams?: Promise<{ [key: string]: string | string[] | undefined }>;
}

/**
 * Legacy alias: `/dashboard/people` → the renamed Relationships tab
 * (`?tab=relationships`). Kept so old links/bookmarks still resolve.
 */
export default async function PeopleRedirect(props: PageProps) {
  const searchParams = await props.searchParams;
  const params = new URLSearchParams({ tab: 'relationships' });

  if (typeof searchParams?.person === 'string') {
    params.set('person', searchParams.person);
  }

  redirect(`/dashboard?${params.toString()}`);
}
