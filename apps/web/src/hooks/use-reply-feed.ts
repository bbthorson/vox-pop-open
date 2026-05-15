'use client';

import { useInfiniteQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import type { ReplyView } from 'shared/types';
import { useAuth } from '@/components/auth/FirebaseAuthProvider';

/**
 * Client-side hook for the cross-prompt reply feed (the Replies tab inbox).
 *
 * Calls `GET /api/v1/replies/feed` through React Query's `useInfiniteQuery`.
 * In production (NEXT_PUBLIC_CORE_API_BASE_URL flipped on), the browser hits
 * core-api directly. In same-origin dev fallback, the path resolves to the
 * apps/web origin — but there's no apps/web /api/v1/replies/feed handler,
 * so dev needs the env var set to localhost:8080 against a running
 * core-api. SSR hydration (in page.tsx) prefetches the first page via
 * `serverProxy.replies.getFeed` and writes it to the same cache key, so the
 * initial render is instant and the network call only fires when the user
 * scrolls past the seeded page.
 */

export type FeedStatusFilter = 'live' | 'archived' | 'all';
export type FeedReadFilter = 'all' | 'read' | 'unread';

export interface ReplyFeedFilters {
    promptId?: string | null;
    status: FeedStatusFilter;
    readStatus: FeedReadFilter;
    dateFrom?: Date | null;
    dateTo?: Date | null;
}

export interface ReplyFeedPage {
    replies: ReplyView[];
    nextCursor: string | null;
}

const PAGE_SIZE = 20;

/**
 * Stable cache-key projection of the filter object. React Query deep-equals
 * the queryKey array, so we project to a plain object whose keys are always
 * in the same order — guards against e.g. a caller spreading the filter and
 * accidentally producing a different key shape for the same logical filter.
 */
function filterKey(f: ReplyFeedFilters) {
    return {
        promptId: f.promptId ?? null,
        status: f.status,
        readStatus: f.readStatus,
        dateFrom: f.dateFrom?.toISOString() ?? null,
        dateTo: f.dateTo?.toISOString() ?? null,
    };
}

/**
 * Build the query-string fragment for one page of the feed.
 */
function buildPath(filters: ReplyFeedFilters, cursor: string | undefined): string {
    const usp = new URLSearchParams();
    usp.set('limit', String(PAGE_SIZE));
    if (cursor) usp.set('cursor', cursor);
    if (filters.promptId) usp.set('promptId', filters.promptId);
    if (filters.status) usp.set('status', filters.status);
    if (filters.readStatus) usp.set('readStatus', filters.readStatus);
    // Same `Invalid Date` defense the server-side orchestrator has — silently
    // omit malformed dates instead of letting toISOString throw.
    if (filters.dateFrom && !Number.isNaN(filters.dateFrom.getTime())) {
        usp.set('dateFrom', filters.dateFrom.toISOString());
    }
    if (filters.dateTo && !Number.isNaN(filters.dateTo.getTime())) {
        usp.set('dateTo', filters.dateTo.toISOString());
    }
    return `/replies/feed?${usp.toString()}`;
}

export function useReplyFeed(filters: ReplyFeedFilters) {
    const { authenticatedApi } = useAuth();

    const query = useInfiniteQuery({
        queryKey: ['replies-feed', filterKey(filters)],
        queryFn: ({ pageParam }) =>
            authenticatedApi.get<ReplyFeedPage>(buildPath(filters, pageParam)),
        getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
        initialPageParam: undefined as string | undefined,
        // The server may have hydrated the first page via HydrationBoundary;
        // don't immediately refetch on mount.
        refetchOnMount: false,
    });

    // Flatten paginated results so the consumer sees a single array.
    const replies = useMemo<ReplyView[]>(
        () => (query.data?.pages ?? []).flatMap((p) => p.replies),
        [query.data],
    );

    return {
        replies,
        isLoading: query.isLoading,
        isFetching: query.isFetching,
        isFetchingNextPage: query.isFetchingNextPage,
        hasNextPage: query.hasNextPage,
        fetchNextPage: query.fetchNextPage,
        error: query.error,
    };
}

export { filterKey as replyFeedFilterKey };
