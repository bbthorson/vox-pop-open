'use client';

import { useMemo } from 'react';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { adaptReply } from '@vox-pop/bff-client/bff-reads';
import { useAuthedQuery } from '@/hooks/use-authed-query';
import type { ReplyView } from 'shared/types/views';
import { TIMING } from '@/config/timing';
import { useDebounce } from './use-debounce';

/**
 * Cross-prompt reply search. Hits `GET /api/v1/replies/search` on the Vox Pop
 * BFF — all matching lives server-side (a bounded scan over the viewer's inbox;
 * see the route). Pure HTTP client, plus the wire→`ReplyView` adaptation every
 * BFF read needs.
 *
 * Stateless: caller owns the query string + filter object. The hook
 * debounces the query (300ms via `TIMING.SEARCH_DEBOUNCE`) and only fires
 * the request when `query.length >= 2` — keeps idle keystrokes off the
 * network and avoids a flood of 1-char requests.
 *
 * Pairs with `useReplyFeed`: above the 2-char threshold the panel renders
 * `searchResults`; below it, the feed pages take over.
 */

interface ReplySearchFilters {
    promptId?: string | null;
    status?: 'live' | 'archived' | 'all';
    readStatus?: 'read' | 'unread' | 'all';
    dateFrom?: string;
    dateTo?: string;
}

interface SearchResponse {
    items: unknown[];
    query: string;
}

const MIN_QUERY_LENGTH = 2;

export function useReplySearch(query: string, filters: ReplySearchFilters = {}) {
    const authenticatedApi = useAuthenticatedApi();
    const debouncedQuery = useDebounce(query, TIMING.SEARCH_DEBOUNCE);

    // Stable projection of the filter object for both the queryKey and the
    // URL. Same trick as `useReplyFeed.filterKey` — guards against caller-side
    // key ordering breaking React Query's deep-equal cache lookup.
    const filterKey = useMemo(
        () => ({
            promptId: filters.promptId ?? null,
            status: filters.status ?? 'live',
            readStatus: filters.readStatus ?? 'all',
            dateFrom: filters.dateFrom ?? null,
            dateTo: filters.dateTo ?? null,
        }),
        [filters.promptId, filters.status, filters.readStatus, filters.dateFrom, filters.dateTo],
    );

    const queryString = useMemo(() => {
        const params = new URLSearchParams();
        params.set('q', debouncedQuery);
        if (filterKey.promptId) params.set('promptId', filterKey.promptId);
        if (filterKey.status && filterKey.status !== 'live') params.set('status', filterKey.status);
        if (filterKey.readStatus && filterKey.readStatus !== 'all')
            params.set('readStatus', filterKey.readStatus);
        if (filterKey.dateFrom) params.set('dateFrom', filterKey.dateFrom);
        if (filterKey.dateTo) params.set('dateTo', filterKey.dateTo);
        return params.toString();
    }, [debouncedQuery, filterKey]);

    const hasQuery = debouncedQuery.length >= MIN_QUERY_LENGTH;

    // `useAuthedQuery` AND-s `enabled` with auth-readiness, so the request only
    // fires once both a non-trivial query exists AND the viewer is signed-in —
    // and re-runs automatically when auth resolves. See use-authed-query.
    const { data, isLoading, isFetching, isAuthHydrating } = useAuthedQuery({
        queryKey: ['reply-search', debouncedQuery, filterKey],
        queryFn: async (): Promise<ReplyView[]> => {
            const res = await authenticatedApi.getData<SearchResponse>(
                `/replies/search?${queryString}`,
            );
            return res.items.map(adaptReply).filter((r): r is ReplyView => r !== null);
        },
        enabled: hasQuery,
        staleTime: TIMING.STALE_TIME.SEARCH,
    });

    return {
        searchResults: data ?? [],
        // Loading while there's a query and either auth is still hydrating or a
        // request is in flight. A signed-out viewer resolves to "No matches"
        // (the disabled query reports neither loading nor fetching), not an
        // infinite spinner.
        isSearching: hasQuery && (isAuthHydrating || isLoading || isFetching),
        /** True when there's a non-trivial query — feeds the panel's "search mode" branch. */
        isSearchMode: hasQuery,
        /**
         * The query `searchResults` were fetched for: the debounced one, not
         * what is in the box. Highlight with this. Highlighting with the raw
         * input marked, for ~300ms after every keystroke, words the results
         * were never searched for (`docs/ux-audit-2026-07.md` R15).
         */
        searchedQuery: debouncedQuery,
        hasResults: !!data,
    };
}
