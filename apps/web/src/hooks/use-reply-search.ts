'use client';

import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useAuthenticatedApi } from '@/components/auth/use-authenticated-api';
import { useAuthState } from '@/components/auth/auth-adapter-scope';
import type { ReplyView } from 'shared/types';
import { TIMING } from '@/config/timing';
import { useDebounce } from './use-debounce';

/**
 * Cross-prompt reply search. Hits `GET /api/v1/replies/search` on core-api
 * — all matching / scoring / projection lives server-side. Pure HTTP client.
 *
 * Stateless: caller owns the query string + filter object. The hook
 * debounces the query (300ms via `TIMING.SEARCH_DEBOUNCE`) and only fires
 * the request when `query.length >= 2` — keeps idle keystrokes off the
 * network and avoids a flood of 1-char requests.
 *
 * Pairs with `useReplyFeed`: above the 2-char threshold the panel renders
 * `searchResults`; below it, the feed pages take over.
 */

export interface ReplySearchFilters {
    promptId?: string | null;
    status?: 'live' | 'archived' | 'all';
    readStatus?: 'read' | 'unread' | 'all';
    dateFrom?: string;
    dateTo?: string;
}

interface SearchResponse {
    items: ReplyView[];
    query: string;
}

const MIN_QUERY_LENGTH = 2;

export function useReplySearch(query: string, filters: ReplySearchFilters = {}) {
    const authenticatedApi = useAuthenticatedApi();
    const debouncedQuery = useDebounce(query, TIMING.SEARCH_DEBOUNCE);

    // Gate the request on auth-readiness. `getToken` returns null while the
    // adapter is still `hydrating`, so firing before sign-in completes sends an
    // unauthenticated request → core-api 401 → a spurious "No matches" that
    // never self-heals (the query key doesn't change when auth later resolves).
    // Waiting for `signed-in` fixes the cold-load-then-immediately-search race.
    // `isHydrating` is tracked separately so the loading state shows only during
    // the brief hydration window — NOT forever once auth resolves to signed-out.
    const authState = useAuthState();
    const isHydrating = authState.status === 'hydrating';
    const isAuthReady = authState.status === 'signed-in';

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
    // Only fire once both conditions hold: a non-trivial query AND auth is
    // ready (a token is obtainable). When auth later flips to `signed-in`,
    // `enabled` transitions to true and React Query runs the query — so the
    // search self-heals instead of being stuck on a stale 401 result.
    const isEnabled = hasQuery && isAuthReady;

    const { data, isLoading, isFetching } = useQuery({
        queryKey: ['reply-search', debouncedQuery, filterKey],
        queryFn: () => authenticatedApi.getData<SearchResponse>(`/replies/search?${queryString}`),
        enabled: isEnabled,
        staleTime: TIMING.STALE_TIME.SEARCH,
    });

    return {
        searchResults: data?.items ?? [],
        // Show the loading state while there's a query AND either auth is still
        // hydrating or an enabled request is in flight. Gating on `isHydrating`
        // (not `!isAuthReady`) means a signed-out viewer resolves to "No matches"
        // instead of an infinite spinner.
        isSearching: hasQuery && (isHydrating || (isEnabled && (isLoading || isFetching))),
        /** True when there's a non-trivial query — feeds the panel's "search mode" branch. */
        isSearchMode: hasQuery,
        hasResults: !!data,
    };
}
