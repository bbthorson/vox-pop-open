'use client';

import { PeopleClient } from '@/components/features/dashboard/PeopleClient';
import { Skeleton } from '@vox-pop/ui/components/ui/skeleton';
import { EmptyState } from '@vox-pop/ui/components/ui/EmptyState';
import { AlertCircle } from 'lucide-react';
import { TIMING } from '@/config/timing';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { useAuthedQuery } from '@/hooks/use-authed-query';
import type { PeopleSortKey } from 'shared/types/people';
import type { EnrichedReplier } from 'shared/types/views';

interface PeopleListData {
  enrichedRepliers: EnrichedReplier[];
}

interface PeoplePageClientProps {
  initialPersonId?: string;
  /**
   * Current org context, threaded from `UnifiedDashboardClient`. The
   * SSR hydration in `dashboard/page.tsx` uses
   * `serverProxy.feeds.getPeopleList(uid, currentOrg)` and stuffs the
   * result into the `['people-list', currentOrg ?? null]` cache key —
   * the client-side refetch below must include the same orgId in
   * both the URL and the cache key, or it would (a) miss the
   * hydrated entry and (b) replace it with the personal-context
   * results after staleTime.
   */
  currentOrgId?: string | null;
  /** List arrangement from the URL — passed straight through to PeopleClient. */
  initialSort?: PeopleSortKey;
  initialQuery?: string;
}

export function PeoplePageClient({
  initialPersonId,
  currentOrgId = null,
  initialSort,
  initialQuery,
}: PeoplePageClientProps) {
  const authenticatedApi = useAuthenticatedApi();

  // Data is pre-populated via server-side HydrationBoundary in
  // dashboard/page.tsx, which sets the cache to `{ enrichedRepliers }`
  // (unwrapped — `serverProxy.feeds.getPeopleList` strips the envelope).
  // The endpoint returns the standard envelope `{ success, data:
  // EnrichedReplier[] }`. Without mapping here, the staleTime-driven refetch
  // would stomp the cache with the wrapped shape, and the
  // `data.enrichedRepliers` access below would silently fall back to `[]` — the
  // People tab going empty after sitting idle. Mapping in queryFn keeps the
  // cache shape stable across hydration and refetch.
  //
  // **The path is `/people`, not `/people/list` (Stream 4 F7 H).** The old path
  // existed on no service at all — not core-api, not the BFF — so the refetch
  // 404'd and the tab silently kept showing the SSR seed until it errored out.
  // The BFF's `GET /people` is viewer-scoped from the token and drops the
  // `?orgId=` filter entirely: orgs are deferred, and that param existed only to
  // scope core-api's per-request recompute across an org's prompts. `currentOrgId`
  // stays in the queryKey so an org switch still busts the cache.
  const { data, isLoading, isAuthHydrating, isError, refetch } = useAuthedQuery({
    queryKey: ['people-list', currentOrgId ?? null],
    queryFn: async (): Promise<PeopleListData> => {
      // `getData` unwraps the standard `{ success, data }` envelope and THROWS
      // an ApiError on a non-success body — React Query surfaces that as an
      // error state (with retries) rather than a silently-empty list. Re-wrap
      // into `{ enrichedRepliers }` so the cache shape matches the SSR seed in
      // dashboard/page.tsx (`{ enrichedRepliers }`), keeping hydration + refetch
      // consistent.
      const enrichedRepliers = await authenticatedApi.getData<EnrichedReplier[]>('/people');
      return { enrichedRepliers: enrichedRepliers ?? [] };
    },
    staleTime: TIMING.STALE_TIME.PEOPLE_LIST,
  });

  // A failed load (after React Query exhausts retries) must show a real error
  // with retry — not the skeleton forever, which is what the old `!data`
  // fall-through did.
  if (isError && !data) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <EmptyState
          icon={AlertCircle}
          title="Couldn't load people"
          description="Something went wrong loading your relationships."
          action={{ label: 'Try again', onClick: () => refetch() }}
        />
      </div>
    );
  }

  if (isLoading || isAuthHydrating || !data) {
    return <PeoplePageSkeleton />;
  }

  return (
    <PeopleClient
      enrichedRepliers={data.enrichedRepliers || []}
      initialPersonId={initialPersonId}
      initialSort={initialSort}
      initialQuery={initialQuery}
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
