'use client';

import { useEffect, useMemo, useRef } from 'react';
import type { ReplyView } from 'shared/types/views';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { adaptReplyPage } from '@vox-pop/web-api/bff-reads';
import { useAuthedInfiniteQuery } from '@/hooks/use-authed-query';
import {
    replyFeedFilterKey,
    type FeedReadFilter,
    type FeedStatusFilter,
    type ReplyFeedFilters,
    type ReplyFeedOrder,
} from '@/hooks/reply-feed-key';

// Re-export the shared types so existing `@/hooks/use-reply-feed` importers
// keep working without churn. The cache-key helper itself lives in the
// server-safe module so dashboard/page.tsx (RSC) can call it without
// tripping Next.js's client-boundary enforcement.
export type { FeedReadFilter, FeedStatusFilter, ReplyFeedFilters, ReplyFeedOrder };
export { replyFeedFilterKey };

/**
 * Client-side hook for the cross-prompt reply feed (the Replies tab inbox).
 *
 * Calls `GET /api/v1/replies/feed` on the **Vox Pop BFF** through React Query's
 * `useInfiniteQuery` (F7 H — it used to hit core-api). Responses are Antiphony
 * composed shapes, so they go through `adaptReplyPage` to land in the cache as
 * `ReplyView` — the SAME shape `serverProxy.replies.getFeed` writes when
 * page.tsx seeds this key via SSR. If the two disagreed, the first
 * staleTime-driven refetch would silently stomp a good seed with an unrenderable
 * one.
 *
 * Dev needs `NEXT_PUBLIC_VOXPOP_API_BASE_URL` pointed at a running BFF; the
 * same-origin fallback has no such handler and will 404.
 */

export interface ReplyFeedPage {
    items: ReplyView[];
    nextCursor: string | null;
}

const PAGE_SIZE = 20;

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
    // Omit the default `newest` so the first page is byte-identical to the
    // SSR-seeded request (which never sends `order`) and hits its cache entry.
    if (filters.order && filters.order !== 'newest') usp.set('order', filters.order);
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
    const authenticatedApi = useAuthenticatedApi();

    // Auth-gated: won't fire until the viewer is signed-in (see use-authed-query).
    // Prevents the cold-load 401 race when a filter changes mid auth-hydration.
    const query = useAuthedInfiniteQuery({
        queryKey: ['replies-feed', replyFeedFilterKey(filters)],
        queryFn: async ({ pageParam }) =>
            adaptReplyPage(
                await authenticatedApi.getData<{ items: unknown[]; nextCursor: string | null }>(
                    buildPath(filters, pageParam),
                ),
            ),
        getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
        initialPageParam: undefined as string | undefined,
        // The server may have hydrated the first page via HydrationBoundary;
        // don't immediately refetch on mount.
        refetchOnMount: false,
    });

    // Dev-only safeguard: warn if the hook fires a fetch on first mount.
    // The dashboard page seeds the cache server-side; a client fetch on
    // mount means the client's first-render filter key drifted from the
    // server's (the bug that motivated dropping localStorage). Catching
    // a regression here is much cheaper than tracking it down via DevTools
    // Network tabs after the fact. Stripped in prod via NODE_ENV gate.
    //
    // Critically, the ref flips on the FIRST tick — whether or not we
    // warned. Without that, a hydrated mount (data present, no warn) leaves
    // the ref `false`, and the very next filter change (which legitimately
    // fetches against a new key) would trip a false-positive warning.
    const hasCheckedMountRef = useRef(false);
    useEffect(() => {
        if (process.env.NODE_ENV !== 'development' || hasCheckedMountRef.current) return;
        if (query.isFetching && !query.data) {
            hasCheckedMountRef.current = true;
            console.warn(
                '[useReplyFeed] Fired a fetch on first mount — SSR cache seed in ' +
                'dashboard/page.tsx may not match this filter key. Check that the ' +
                'client and server compute the same replyFeedFilterKey for filters:',
                filters,
            );
        } else if (query.data) {
            hasCheckedMountRef.current = true;
        }
    }, [query.isFetching, query.data, filters]);

    // Flatten paginated results so the consumer sees a single array.
    const replies = useMemo<ReplyView[]>(
        () => (query.data?.pages ?? []).flatMap((p) => p.items),
        [query.data],
    );

    return {
        replies,
        // Treat the auth-hydration window as loading so the inbox shows
        // skeletons rather than an empty flash before the gated query fires.
        isLoading: query.isLoading || query.isAuthHydrating,
        isFetching: query.isFetching,
        isFetchingNextPage: query.isFetchingNextPage,
        hasNextPage: query.hasNextPage,
        fetchNextPage: query.fetchNextPage,
        error: query.error,
        isError: query.isError,
        refetch: query.refetch,
    };
}
