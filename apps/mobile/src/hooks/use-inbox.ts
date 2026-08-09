import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { useAuth } from '@/auth/AuthContext';
import type { InboxRow } from '@/db';
import { queryKeys } from '@/lib/query-keys';
import {
    DEFAULT_INBOX_FILTERS,
    inboxFilterKey,
    SEARCH_DEBOUNCE_MS,
    SEARCH_MIN_LENGTH,
    type InboxFilters,
} from '@/services/inbox-query';
import * as inbox from '@/services/inbox';
import { useDebounce } from './use-debounce';

/**
 * Inbox data hooks — the app's read path to the BFF.
 *
 * **Cache-first, network-refreshed.** `placeholderData` paints the SQLite cache
 * on the very first frame (op-sqlite is synchronous over JSI, so this costs
 * nothing) while the fetch runs behind it. `placeholderData` rather than
 * `initialData` on purpose: `initialData` is treated as fresh and would sit
 * under `staleTime` without ever hitting the network, which is exactly the bug
 * that makes a cache look like a data layer while never refreshing.
 *
 * **Offline is not a special case.** Every service call ends by re-reading the
 * cache, so the online and offline renders run the same code; a failed fetch
 * just leaves the last good cache on screen (see `snapshot` below).
 *
 * **Pagination lives here, not in SQLite.** A cursor is a position in one
 * filtered server sequence, so it is held in the React Query entry keyed by
 * those filters and nowhere else — changing the filter starts a fresh entry
 * from a null cursor. See the long note in `services/inbox.ts`.
 */

/** What `useInboxFeed` hands back before any request has ever succeeded. */
function emptySnapshot(filters: InboxFilters): inbox.FeedSnapshot {
    return { rows: inbox.listCachedFeed(filters), nextCursor: null };
}

/**
 * The feed, newest first, narrowed by `filters`.
 *
 * Newest-first is the only order available: Antiphony's `GET /posts` has no
 * `order` param and the BFF cannot synthesize one over forward cursor
 * pagination, so there is deliberately no sort control — see tech-debt #9,
 * archived to docs/archive/tech-debt-resolved-2026H1.md.
 */
export function useInboxFeed(filters: InboxFilters = DEFAULT_INBOX_FILTERS) {
    // Gated on a resolved session. `(tabs)/_layout` calls this above its own
    // auth guard (hooks cannot sit behind an early return), so without
    // `enabled` a cold start fires the request before Firebase has restored the
    // user — an unauthenticated call that 401s and burns both retries. The
    // cached rows still render meanwhile, so gating costs nothing visually.
    const { user } = useAuth();
    const queryClient = useQueryClient();
    const queryKey = queryKeys.inbox.feed(inboxFilterKey(filters));

    const query = useQuery<inbox.FeedSnapshot>({
        queryKey,
        queryFn: () => inbox.pullFeed(filters, null),
        placeholderData: () => emptySnapshot(filters),
        enabled: user != null,
    });

    // On a failed refresh React Query hands back `undefined`, not the
    // placeholder — so read the cache directly rather than showing an empty
    // inbox to someone who is merely offline.
    const snapshot = query.data ?? emptySnapshot(filters);

    // Paging is a mutation rather than `useInfiniteQuery`: the rendered list is
    // a cache query, not an accumulation of page payloads (note 3 in
    // services/inbox.ts), so there are no per-page entries for an infinite
    // query to hold. What a page actually produces is a deeper cache and a new
    // cursor, and `setQueryData` is the honest way to record that.
    const loadMore = useMutation({
        mutationFn: (cursor: string) => inbox.pullFeed(filters, cursor),
        onSuccess: (next) => queryClient.setQueryData(queryKey, next),
    });

    const fetchNextPage = useCallback(() => {
        const cursor = snapshot.nextCursor;
        // `FlatList.onEndReached` fires repeatedly while the user hovers at the
        // bottom, so the in-flight guards are load-bearing, not defensive.
        if (cursor == null || loadMore.isPending || query.isFetching) return;
        loadMore.mutate(cursor);
    }, [snapshot.nextCursor, loadMore, query.isFetching]);

    return {
        ...query,
        rows: snapshot.rows,
        hasNextPage: snapshot.nextCursor != null,
        isFetchingNextPage: loadMore.isPending,
        fetchNextPage,
    };
}

/**
 * Cross-prompt transcript search, narrowed by the same filters as the feed.
 *
 * Stateless: the caller owns the query string. Debounced (300ms, matching
 * web's `TIMING.SEARCH_DEBOUNCE`) and only fired at 2+ characters, which is
 * also the BFF's floor (`q` is `z.string().min(2)`) — a shorter query would be
 * a guaranteed 400.
 *
 * Pairs with {@link useInboxFeed}: above the threshold the screen renders
 * `results`; below it, the feed takes over.
 */
export function useReplySearch(query: string, filters: InboxFilters = DEFAULT_INBOX_FILTERS) {
    const { user } = useAuth();
    // Trim before debouncing so trailing whitespace can't hold the query one
    // character above the threshold, nor produce a second cache entry for what
    // is the same search.
    const debouncedQuery = useDebounce(query.trim(), SEARCH_DEBOUNCE_MS);
    const isSearchMode = debouncedQuery.length >= SEARCH_MIN_LENGTH;

    const searchQuery = useQuery<InboxRow[]>({
        queryKey: queryKeys.inbox.search(debouncedQuery, inboxFilterKey(filters)),
        queryFn: () => inbox.searchReplies(debouncedQuery, filters),
        enabled: user != null && isSearchMode,
    });

    return {
        results: searchQuery.data ?? [],
        // A disabled query reports neither loading nor fetching, so a
        // below-threshold or signed-out state resolves to "no matches" rather
        // than an spinner that never stops.
        isSearching: isSearchMode && (searchQuery.isLoading || searchQuery.isFetching),
        /** True when a non-trivial query is active — the screen's "search mode". */
        isSearchMode,
        isError: searchQuery.isError,
    };
}

/** One voicemail, served from the cache the feed already populated. */
export function useReply(replyId: string) {
    return useQuery<InboxRow | null>({
        queryKey: queryKeys.inbox.detail(replyId),
        queryFn: async () => inbox.getCached(replyId),
        placeholderData: () => inbox.getCached(replyId),
    });
}

/**
 * Unread badge count.
 *
 * Mounts the DEFAULT feed, which is also what the Inbox tab mounts whenever the
 * user hasn't changed the filter — so in the common case React Query dedupes
 * the two to a single request. When the screen IS filtered, the badge's query
 * and the screen's are different keys and both fetch; that is one extra request
 * in exchange for a badge that keeps counting the whole live inbox instead of
 * whatever slice happens to be on screen.
 *
 * Counting `rows` rather than a `SELECT COUNT(*)` is deliberate: the rows are
 * already the full set of cached live voicemails (the feed is not windowed),
 * and deriving from them means the badge re-renders with the list instead of
 * needing its own invalidation path.
 */
export function useUnreadCount(): number {
    const { rows } = useInboxFeed();
    return rows.reduce((n, r) => n + (r.is_unread ? 1 : 0), 0);
}

/** Clear the unread flag on one row of a list, leaving the rest untouched. */
function withRowRead(rows: InboxRow[], replyId: string): InboxRow[] {
    return rows.map((row) => (row.id === replyId ? { ...row, is_unread: 0 } : row));
}

/**
 * Mark a voicemail read (local write + BFF call).
 *
 * Patches the affected row inside every cached feed and search result rather
 * than invalidating them. Invalidating would mark the feed stale and — because
 * the inbox tab is still mounted underneath the pushed detail route —
 * immediately refetch it over the network, turning every voicemail you open
 * into an extra feed request. The local SQLite write has already happened, so a
 * round-trip could only return the same rows.
 *
 * The patch is a prefix match over `['inbox','feed']` / `['inbox','search']`
 * because this mutation has no idea which filters are on screen, and a
 * voicemail opened from a search result has to clear its dot in the feed behind
 * it too.
 *
 * Note the row is patched, not dropped: reading a voicemail while the "Unread"
 * view is active leaves it in place until the next refresh, rather than
 * yanking it out from under the finger that just tapped it.
 */
export function useMarkRead() {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: (replyId: string) => inbox.markReadSynced(replyId),
        onSuccess: (_data, replyId) => {
            queryClient.setQueriesData<inbox.FeedSnapshot>(
                { queryKey: queryKeys.inbox.feed() },
                (snapshot) =>
                    snapshot && { ...snapshot, rows: withRowRead(snapshot.rows, replyId) },
            );
            queryClient.setQueriesData<InboxRow[]>(
                { queryKey: queryKeys.inbox.search() },
                (results) => results && withRowRead(results, replyId),
            );
            queryClient.setQueryData(queryKeys.inbox.detail(replyId), inbox.getCached(replyId));
        },
    });
}
