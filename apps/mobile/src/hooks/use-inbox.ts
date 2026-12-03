import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { REPLY_VIEW_OPTIONS } from '@vox-pop/shared/types/replies';
import { useCallback, useMemo } from 'react';
import { useAuth } from '@/auth/AuthContext';
import { toast } from '@/components/Toast';
import type { InboxRow, ReplyInboxStatus } from '@/db';
import { queryKeys } from '@/lib/query-keys';
import { adjacentReplyIds } from '@/services/inbox-cache';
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
    // `enabled` a cold start fires the request before the session store has restored the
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
 * Resolve a playable audio URL for a voicemail. Signed reply URLs are stripped
 * before SQLite persistence, so when `cachedAudioUrl` is null we resolve a
 * fresh signed URL from memory or `GET /replies/{id}`.
 */
export function useReplyAudioUrl(replyId: string, cachedAudioUrl: string | null | undefined) {
    const { user } = useAuth();
    return useQuery<string | null>({
        queryKey: [...queryKeys.inbox.detail(replyId), 'audio-url'],
        queryFn: () => inbox.fetchReplyAudioUrl(replyId),
        enabled: user != null && Boolean(replyId) && !cachedAudioUrl,
        staleTime: 5 * 60_000,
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

/**
 * ── Publishing a local write back into the React Query caches ──────────────
 *
 * Neither helper below invalidates. Invalidating would mark the feed stale and —
 * because the inbox tab is still mounted underneath the pushed detail route —
 * immediately refetch it over the network, turning every action into an extra
 * feed request. The local SQLite write has already happened, so a round-trip
 * could only return the same rows.
 *
 * Both reach every cached feed and search entry by PREFIX match over
 * `['inbox','feed']` / `['inbox','search']`, because a mutation has no idea
 * which filters are on screen, and a voicemail acted on from a search result has
 * to update in the feed behind it too.
 *
 * Which of the two a mutation wants is a UX decision, not a technical one — see
 * each one's note.
 */

/** Patch one row in every cached search result set. */
function patchCachedSearches(
    queryClient: QueryClient,
    replyId: string,
    patch: Partial<InboxRow>,
): void {
    queryClient.setQueriesData<InboxRow[]>(
        { queryKey: queryKeys.inbox.search() },
        (results) =>
            results?.map((row) => (row.id === replyId ? { ...row, ...patch } : row)),
    );
}

/** Republish one row's detail entry from SQLite. */
function publishCachedDetail(queryClient: QueryClient, replyId: string): void {
    queryClient.setQueryData(queryKeys.inbox.detail(replyId), inbox.getCached(replyId));
}

/** Apply a field patch to one row wherever it is cached, leaving it in place. */
function patchCachedRow(
    queryClient: QueryClient,
    replyId: string,
    patch: Partial<InboxRow>,
): void {
    queryClient.setQueriesData<inbox.FeedSnapshot>(
        { queryKey: queryKeys.inbox.feed() },
        (snapshot) =>
            snapshot && {
                ...snapshot,
                rows: snapshot.rows.map((row) =>
                    row.id === replyId ? { ...row, ...patch } : row,
                ),
            },
    );
    patchCachedSearches(queryClient, replyId, patch);
    publishCachedDetail(queryClient, replyId);
}

/**
 * Recover the filters a cached feed entry was keyed by.
 *
 * The key is `['inbox','feed', inboxFilterKey(filters)]`, so the filters are
 * right there — but as `Record<string, unknown>`, and the bare prefix key has no
 * third element at all. Validated rather than cast: an unrecognized `view` would
 * otherwise reach `buildFeedWhere` and silently produce the wrong predicate.
 */
function feedFiltersFromKey(key: readonly unknown[]): InboxFilters | null {
    const raw = key[2];
    if (raw == null || typeof raw !== 'object') return null;
    const { view, promptId } = raw as Partial<InboxFilters>;
    if (!REPLY_VIEW_OPTIONS.some((option) => option.value === view)) return null;
    return { view: view as InboxFilters['view'], promptId: promptId ?? null };
}

/**
 * Re-run every cached feed's own query against SQLite, then patch the row's
 * other homes.
 *
 * For mutations that change which rows MATCH a filter — archiving has to remove
 * the row from Live and add it to Archived, and patching a field in place could
 * do neither. Re-reading is honest about it, and cheap: the cache is the render
 * source and op-sqlite is synchronous over JSI.
 *
 * Search results are patched, not requeried, because they are a server-ranked id
 * list rather than a cache query — there is no local predicate to re-run. The
 * row keeps its place until the next search, which is the same "don't yank it
 * out from under the finger" the read patch relies on.
 *
 * `nextCursor` is carried over untouched: it describes a position in the
 * server's walk, which a local write does not move.
 */
function requeryCachedFeeds(
    queryClient: QueryClient,
    replyId: string,
    patch: Partial<InboxRow>,
): void {
    for (const query of queryClient.getQueryCache().findAll({ queryKey: queryKeys.inbox.feed() })) {
        const filters = feedFiltersFromKey(query.queryKey);
        if (filters == null) continue;
        queryClient.setQueryData<inbox.FeedSnapshot>(
            query.queryKey,
            (snapshot) => snapshot && { ...snapshot, rows: inbox.listCachedFeed(filters) },
        );
    }
    patchCachedSearches(queryClient, replyId, patch);
    publishCachedDetail(queryClient, replyId);
}

/** Snapshot a row before an optimistic write, for rollback. */
function snapshotRow(replyId: string): InboxRow | null {
    return inbox.getCached(replyId);
}

/**
 * Mark a voicemail read — implicit, fire-and-forget.
 *
 * The local write happens in `onMutate`, not around the request: the dot has to
 * clear on the frame the voicemail opens, and `pushRead` swallows its own
 * failures, so waiting for it would only add latency to a result that never
 * changes.
 *
 * The user never asked for this (opening the voicemail did), so a failure gets
 * no toast and no rollback: the local decision stands, and the flag on the row
 * keeps a later refresh from resurrecting the dot until the write lands.
 *
 * The row is patched, not dropped: reading a voicemail while the "Unread" view
 * is active leaves it in place until the next refresh, rather than yanking it
 * out from under the finger that just tapped it.
 */
export function useMarkRead() {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: (replyId: string) => inbox.pushRead(replyId),
        onMutate: (replyId: string) => {
            inbox.markRead(replyId);
            patchCachedRow(queryClient, replyId, { is_unread: 0 });
        },
    });
}

/**
 * Mark a voicemail unread again — explicit, so it reports failure.
 *
 * The escape hatch from the automatic mark-on-open above. Rolls the row back on
 * failure: the user chose this, so it must not sit there lying about its state
 * in the gap before a refresh. Patched in place for the same reason mark-read is
 * — an unread voicemail qualifies for the view it is already being shown in.
 */
export function useMarkUnread() {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: (replyId: string) => inbox.pushUnread(replyId),
        onMutate: (replyId: string) => {
            const previous = snapshotRow(replyId);
            inbox.markUnread(replyId);
            patchCachedRow(queryClient, replyId, { is_unread: 1 });
            return { previous };
        },
        onError: (_err, replyId, context) => {
            if (context?.previous) {
                inbox.restoreLocalField(replyId, 'is_unread', context.previous);
                patchCachedRow(queryClient, replyId, {
                    is_unread: context.previous.is_unread,
                });
            }
            toast.error('Failed to mark unread');
        },
    });
}

/**
 * Archive or restore a voicemail.
 *
 * Not delete: `PATCH /replies/{id}/status` accepts `live | archived` only, and
 * destroying the audio would mean deleting the Antiphony post — a platform
 * concern. Archive is the real triage action, and it is reversible.
 *
 * Requeries rather than patches, because this is the one action whose whole
 * point is that the row LEAVES the list it was in. Optimistic for the same
 * reason as web: leaving it on screen for a round-trip reads as the action
 * having failed.
 */
export function useReplyStatus() {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: ({ replyId, status }: { replyId: string; status: ReplyInboxStatus }) =>
            inbox.pushStatus(replyId, status),
        onMutate: ({ replyId, status }) => {
            const previous = snapshotRow(replyId);
            inbox.setStatus(replyId, status);
            requeryCachedFeeds(queryClient, replyId, { status });
            return { previous };
        },
        onError: (_err, { replyId }, context) => {
            if (context?.previous) {
                inbox.restoreLocalField(replyId, 'status', context.previous);
                requeryCachedFeeds(queryClient, replyId, { status: context.previous.status });
            }
            toast.error('Failed to update voicemail');
        },
        onSuccess: (_data, { status }) => {
            toast.success(status === 'archived' ? 'Voicemail archived' : 'Voicemail restored');
        },
    });
}

/**
 * Save private notes on a voicemail.
 *
 * **A plain async function, not a `useMutation`.** `NotesField` flushes a
 * pending edit from its unmount cleanup, and on mobile the thing that unmounts
 * it is navigating away — so the save has to outlive the component that started
 * it. A mutation observer is torn down at exactly that moment, and the field
 * already owns the saving/saved/error state a mutation would duplicate. What is
 * left is the local write, the publish, and the push, which is this. It rejects
 * on failure, which is what the field's indicator reads.
 *
 * The one write here that does NOT roll back. The other three flip a value the
 * row visibly reflects, so a rejected write has to be undone or the row lies;
 * notes are text the user typed, and discarding it to match the server would be
 * data loss. So the local write stands, the row stays flagged, and the field
 * offers a Retry — the same contract web's `NotesField` has.
 */
export function useSaveReplyNotes() {
    const queryClient = useQueryClient();

    return useCallback(
        async (replyId: string, notes: string) => {
            inbox.setNotes(replyId, notes);
            // Nothing filters on notes, so a patch is the whole update.
            patchCachedRow(queryClient, replyId, { notes });
            await inbox.pushNotes(replyId, notes);
        },
        [queryClient],
    );
}

/**
 * The voicemails either side of this one, for the detail screen's pager.
 *
 * Reads the feed the inbox tab already has cached for `filters` WITHOUT mounting
 * a fetcher of its own: the tab is still mounted underneath this route and owns
 * refreshing. A plain `useInboxFeed()` call here would add an observer that
 * refetches as soon as the query is stale, which is the extra-request cost
 * `useMarkRead` goes out of its way to avoid.
 *
 * Web needs none of this — its list sits permanently beside the detail pane, so
 * the next voicemail is one click away. The pager is what replaces that once the
 * list is a route away.
 */
export function useAdjacentReplies(
    replyId: string,
    filters: InboxFilters = DEFAULT_INBOX_FILTERS,
) {
    const query = useQuery<inbox.FeedSnapshot>({
        queryKey: queryKeys.inbox.feed(inboxFilterKey(filters)),
        queryFn: () => inbox.pullFeed(filters, null),
        placeholderData: () => emptySnapshot(filters),
        enabled: false,
    });
    const rows = query.data?.rows ?? inbox.listCachedFeed(filters);
    return useMemo(() => adjacentReplyIds(rows.map((r) => r.id), replyId), [rows, replyId]);
}
