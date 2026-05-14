'use client';

import { useQuery } from '@tanstack/react-query';
import { PeopleClient } from '@/components/features/dashboard/PeopleClient';
import { Skeleton } from '@/components/ui/skeleton';
import { TIMING } from '@/config/timing';
import { useAuth } from '@/components/auth/FirebaseAuthProvider';
import type { EnrichedReplier } from 'shared/types';

interface PeopleListData {
  enrichedRepliers: EnrichedReplier[];
}

interface PeoplePageClientProps {
  initialPersonId?: string;
}

export function PeoplePageClient({ initialPersonId }: PeoplePageClientProps) {
  const { authenticatedApi } = useAuth();

  // Data is pre-populated via server-side HydrationBoundary.
  // This query reads from cache on first render (no spinner),
  // and refetches when staleTime expires.
  const { data, isLoading } = useQuery({
    queryKey: ['people-list'],
    queryFn: () => authenticatedApi.get<PeopleListData>('/people/list'),
    staleTime: TIMING.STALE_TIME.PEOPLE_LIST,
  });

  if (isLoading || !data) {
    return <PeoplePageSkeleton />;
  }

  return (
    <PeopleClient
      enrichedRepliers={data.enrichedRepliers || []}
      initialPersonId={initialPersonId}
    />
  );
}

function PeoplePageSkeleton() {
  return (
    <div className="flex h-full">
      <div className="w-[300px] border-r border-border p-4 space-y-3">
        {[1, 2, 3, 4, 5].map(i => (
          <div key={i} className="flex items-center gap-3">
            <Skeleton className="h-9 w-9 rounded-full" />
            <div className="flex-1 space-y-1">
              <Skeleton className="h-4 w-24" />
              <Skeleton className="h-3 w-16" />
            </div>
          </div>
        ))}
      </div>
      <div className="flex-1 flex items-center justify-center text-muted-foreground">
        Loading people...
      </div>
    </div>
  );
}
