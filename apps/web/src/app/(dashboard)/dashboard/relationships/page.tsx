import { redirect } from 'next/navigation';

interface PageProps {
  searchParams?: Promise<{ [key: string]: string | string[] | undefined }>;
}

/**
 * Path-form alias for the Relationships tab → canonical
 * `/dashboard?tab=relationships` (the always-present-tab-param convention, #4).
 * Passes through the `person` deep-link selection param.
 */
export default async function RelationshipsRedirect(props: PageProps) {
  const searchParams = await props.searchParams;
  const params = new URLSearchParams({ tab: 'relationships' });

  if (typeof searchParams?.person === 'string') {
    params.set('person', searchParams.person);
  }

  redirect(`/dashboard?${params.toString()}`);
}
