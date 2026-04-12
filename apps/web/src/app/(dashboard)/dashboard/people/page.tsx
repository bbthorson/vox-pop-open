import { redirect } from 'next/navigation';

interface PageProps {
  searchParams?: Promise<{ [key: string]: string | string[] | undefined }>;
}

/** Redirect legacy /dashboard/people URLs to unified /dashboard page */
export default async function PeopleRedirect(props: PageProps) {
  const searchParams = await props.searchParams;
  const params = new URLSearchParams({ tab: 'people' });

  if (typeof searchParams?.person === 'string') {
    params.set('person', searchParams.person);
  }

  redirect(`/dashboard?${params.toString()}`);
}
