'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState, Suspense } from 'react';
import dynamic from 'next/dynamic';
import { useAuthedQuery } from '@/hooks/use-authed-query';
import { WorkspaceLayout } from '@/components/layout/WorkspaceLayout';
import { useDashboardTab } from '@/contexts/DashboardTabContext';
import { ReplyFeedPanel } from './panels/ReplyFeedPanel';
import {
    useReplyFeed,
    type ReplyFeedFilters as Filters,
    type FeedStatusFilter,
    type FeedReadFilter,
} from '@/hooks/use-reply-feed';
import { useReplySearch } from '@/hooks/use-reply-search';
import { useReplyStatusMutation } from '@/hooks/use-reply-status';
import { useClearUnreadBadgeWhileViewing, useReplyRead } from '@/hooks/use-reply-read';
import { useUrlSyncedSelection } from '@/hooks/use-url-synced-selection';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { adaptReply } from '@vox-pop/bff-client/bff-reads';
import { ApiError } from '@vox-pop/bff-client/client';
import { Skeleton } from '@vox-pop/ui/components/ui/skeleton';
import type { PromptView, ReplyView } from 'shared/types/views';

const ReplyDetailPanel = dynamic(
    () => import('./panels/ReplyDetailPanel').then((m) => m.ReplyDetailPanel),
    { loading: () => <DetailSkeleton /> }
);

interface RepliesTabProps {
    initialReplyId?: string;
    initialPromptId?: string | null;
    /**
     * Initial status filter from URL (`?status=`). Falls back to default
     * ('live') when undefined or invalid.
     */
    initialStatus?: FeedStatusFilter;
    /**
     * Initial read-state filter from URL (`?readStatus=`). Falls back to
     * default ('all') when undefined or invalid.
     */
    initialReadStatus?: FeedReadFilter;
    /**
     * Initial search query from URL (`?q=`). Seeded from the server so a
     * shared or refreshed search link renders its results (R7).
     */
    initialSearchQuery?: string;
    /**
     * Prompts list passed down from the dashboard's server-side fetch. Used
     * to resolve the prompt-title chip on each reply row and to populate the
     * filter Selects' prompt picker. Avoids the hook owning a second fetch.
     */
    initialPrompts: PromptView[];
}

const DEFAULT_FILTERS: Filters = {
    promptId: null,
    status: 'live',
    readStatus: 'all',
    order: 'newest',
};

export function RepliesTab({
    initialReplyId,
    initialPromptId,
    initialStatus,
    initialReadStatus,
    initialSearchQuery,
    initialPrompts,
}: RepliesTabProps) {
    // Filter state is seeded purely from the server-passed URL props. URL is
    // the single source of truth — bookmarks and back/forward provide the
    // "remember where I was" UX without dragging `localStorage` into the
    // hydration path.
    //
    // Earlier revisions read `localStorage` inside `useState`'s initializer,
    // which silently broke SSR-hydration: the server seeded React Query's
    // cache for the URL-derived filter key, but the client's first render
    // computed a *different* key from localStorage → the cache lookup
    // missed → `useInfiniteQuery` fired an unwanted `/replies/feed` request
    // on mount. Pure URL → server and client compute the same filter key
    // deterministically; the SSR-seeded page hits the cache; no fetch.
    const [filters, setFilters] = useState<Filters>(() => ({
        promptId: initialPromptId ?? null,
        status: initialStatus ?? DEFAULT_FILTERS.status,
        readStatus: initialReadStatus ?? DEFAULT_FILTERS.readStatus,
        // Sort is a session-only client toggle (not URL-synced), so it always
        // starts at the default — which keeps the SSR feed seed (newest) valid
        // on first paint. The popstate handler preserves it via `...prev`.
        order: DEFAULT_FILTERS.order,
    }));
    // Selection uses the shared URL-sync hook (push-based, popstate-listening,
    // other params preserved). `resetReplySelection` nulls the selection without
    // touching the URL — used by the tab-tap reset effect below.
    const [selectedReplyId, setSelectedReplyId, resetReplySelection] = useUrlSyncedSelection('replyId', initialReplyId ?? null);

    // Scroll container for the reply list — reset to top when the tab is tapped.
    const listScrollRef = useRef<HTMLDivElement>(null);

    // Search query is owned here so it can be threaded into both the panel's
    // Input and the `useReplySearch` hook below — and into ReplyListItem for
    // result-text highlighting. Seeded from `?q=` (server-passed, same as the
    // filters) so a search view survives a refresh and can be shared (R7).
    // Declared above the reset-on-tab-tap effect, which clears it.
    const [searchQuery, setSearchQueryState] = useState(initialSearchQuery ?? '');

    // Reset-to-list on bottom-nav tab tap. `resetNonce` bumps on every tap
    // (including a re-tap of the active tab). The mount-skip guard is critical:
    // without it, a direct deep-link to `/dashboard?replyId=xyz` would clear the
    // SSR-seeded selection on first paint — breaking the deep link and the
    // no-refetch hydration path. `switchTab` already stripped `?replyId` from
    // the URL, so we use the URL-silent `resetReplySelection` here.
    const { resetNonce, activeTab } = useDashboardTab();
    const seenNonceRef = useRef(resetNonce);
    useEffect(() => {
        if (resetNonce === seenNonceRef.current) return;
        seenNonceRef.current = resetNonce;
        resetReplySelection();
        // Clear the search too (R7). Tapping Replies to "get back to my inbox"
        // used to hand back a filtered list with the search box still full,
        // because the reset cleared selection and scroll but not the query.
        // `switchTab` already stripped `?q=` from the URL, so — like
        // `resetReplySelection` — this writes state only.
        setSearchQueryState('');
        // Drop the prompt filter too. It is the only filter `switchTab` strips
        // from the URL, because it's the only one this tab does not exclusively
        // own — `promptId` is also the Prompts tab's *selection*, and this tab
        // is mounted (hidden) the whole time, seeded from whatever `?promptId=`
        // the page landed on. Post-publish that is a brand-new prompt with zero
        // replies, so without this the first tap on Inbox showed an empty feed.
        // Status/readStatus are deliberately NOT reset: those are the Inbox's
        // own durable, shareable filters and `switchTab` leaves them on the URL.
        setFilters((prev) => (prev.promptId === null ? prev : { ...prev, promptId: null }));
        listScrollRef.current?.scrollTo({ top: 0 });
    }, [resetNonce, resetReplySelection]);

    // Build a dashboard URL from the current one, overriding the given params
    // (null removes). Always pins `tab=inbox` — everything this component
    // writes belongs to the Inbox tab. Declared here, above its consumers,
    // because both the search mirror and the filter mirror depend on it.
    const buildUrl = useCallback((params: Record<string, string | null>) => {
        const sp = new URLSearchParams(window.location.search);
        sp.set('tab', 'inbox');
        for (const [k, v] of Object.entries(params)) {
            if (v === null || v === '') sp.delete(k);
            else sp.set(k, v);
        }
        return `/?${sp.toString()}`;
    }, []);

    // Mirror the query to `?q=` with **replaceState**, deliberately unlike the
    // filters below. Search is typed a character at a time; pushing an entry
    // per keystroke would bury the previous real view under a dozen history
    // steps and make Back useless. Replacing keeps the view shareable,
    // bookmarkable and refresh-proof — the parts of R7 that matter — without
    // turning the back button into a slow backspace.
    const setSearchQuery = useCallback(
        (next: string) => {
            setSearchQueryState(next);
            window.history.replaceState(null, '', buildUrl({ q: next || null }));
        },
        [buildUrl],
    );

    const {
        replies: feedReplies,
        isLoading: isFeedLoading,
        isError: isFeedError,
        refetch: refetchFeed,
        isFetchingNextPage,
        hasNextPage,
        fetchNextPage,
    } = useReplyFeed(filters);

    // Search runs against `/api/v1/replies/search` on core-api. The hook
    // returns empty results below the 2-char threshold; we use `isSearchMode`
    // to know when to swap the panel's data source.
    const {
        searchResults,
        isSearching,
        isSearchMode,
        searchedQuery,
    } = useReplySearch(searchQuery, {
        promptId: filters.promptId ?? undefined,
        status: filters.status,
        readStatus: filters.readStatus,
    });

    const replies = isSearchMode ? searchResults : feedReplies;
    const isLoading = isSearchMode ? isSearching : isFeedLoading;

    // Memoize the prompts lookup so the panel can resolve chip titles in O(1)
    // without re-building the map on every reply-row render.
    const promptsById = useMemo(() => {
        const m = new Map<string, PromptView>();
        for (const p of initialPrompts) m.set(p.record.id, p);
        return m;
    }, [initialPrompts]);

    const statusMutation = useReplyStatusMutation({ activePromptId: null });

    const handleChangeFilters = useCallback(
        (next: Filters) => {
            setFilters(next);
            // Mirror non-default filter values to the URL so the resulting
            // view is shareable / bookmarkable. Defaults (`status=live`,
            // `readStatus=all`) are omitted to keep the URL clean for the
            // common landing case.
            //
            // **push**, not replace (R8). Changing a filter is a deliberate,
            // discrete move to a different view, and Back should undo it —
            // the same reasoning that makes a tab switch push. This is also
            // what finally gives the `popstate` listener below something to
            // do: while filters were written with `replaceState`, no two
            // history entries could ever differ by a filter, so the listener
            // ran on every Back and always found nothing to restore.
            window.history.pushState(
                null,
                '',
                buildUrl({
                    promptId: next.promptId ?? null,
                    status: next.status === 'live' ? null : next.status,
                    readStatus: next.readStatus === 'all' ? null : next.readStatus,
                }),
            );
        },
        [buildUrl],
    );

    // Opening a reply is what marks it read — the same contract as every mail
    // client. `markRead` is idempotent per session and skips the request when
    // the cached copy is already read, so re-clicking the open row is free.
    // Note this also fires for keyboard selection (Enter/Space on a row), which
    // is intended: activating a row is a deliberate act, unlike arrowing past it
    // (ArrowUp/Down only move focus in DashboardListRow, they don't select).
    const { markRead, markUnread } = useReplyRead();
    useClearUnreadBadgeWhileViewing(activeTab === 'inbox');

    const handleSelectReply = useCallback(
        (reply: ReplyView) => {
            setSelectedReplyId(reply.record.id);
            markRead(reply.record.id);
        },
        [setSelectedReplyId, markRead],
    );


    const handleClearSelection = useCallback(
        () => setSelectedReplyId(null),
        [setSelectedReplyId],
    );

    // Archive / restore only. Selection deliberately survives both: an archived
    // reply is still readable, and the detail pane showing it (with its
    // "Archived" banner) is the confirmation that the action worked.
    const handleStatusChange = useCallback(
        (replyId: string, status: 'live' | 'archived') => {
            statusMutation.mutate({ replyId, status });
        },
        [statusMutation],
    );

    // Sync filter + search state from URL on browser back/forward. Selection
    // sync is handled by `useUrlSyncedSelection` above; this listener owns the
    // rest. Unknown values fall back to defaults rather than throwing.
    useEffect(() => {
        const onPopState = () => {
            const sp = new URLSearchParams(window.location.search);
            // Search writes with `replaceState`, so no two adjacent entries
            // differ by `q` alone — but a tab switch or filter change pushed
            // while a search was active leaves entries that DO carry it, and
            // stepping back onto one has to restore the box.
            setSearchQueryState(sp.get('q') ?? '');
            const promptId = sp.get('promptId');
            const rawStatus = sp.get('status');
            const status: FeedStatusFilter =
                rawStatus === 'archived' || rawStatus === 'all' ? rawStatus : 'live';
            const rawRead = sp.get('readStatus');
            const readStatus: FeedReadFilter =
                rawRead === 'unread' || rawRead === 'read' ? rawRead : 'all';
            setFilters((prev) => {
                if (
                    prev.promptId === (promptId || null) &&
                    prev.status === status &&
                    prev.readStatus === readStatus
                ) {
                    return prev;
                }
                return { ...prev, promptId: promptId || null, status, readStatus };
            });
        };
        window.addEventListener('popstate', onPopState);
        return () => window.removeEventListener('popstate', onPopState);
    }, []);

    // Feed-page lookup first. When `selectedReplyId` deep-links to a reply
    // past the loaded page(s), `find()` returns nothing — fall back to a
    // single-reply fetch keyed under `['reply', id]`. SSR may have already
    // hydrated that key in `page.tsx`, in which case the first paint is
    // instant; otherwise the query fires once on mount.
    const inFeedReply = replies.find((r) => r.record.id === selectedReplyId) ?? null;
    const authenticatedApi = useAuthenticatedApi();
    const fallbackReplyQuery = useAuthedQuery({
        queryKey: ['reply', selectedReplyId],
        // Only fetch when (a) an id is selected and (b) it's not already in
        // the loaded feed pages. Avoids a redundant round-trip for the
        // common case of selecting a reply visible in the list.
        enabled: Boolean(selectedReplyId) && !inFeedReply,
        queryFn: async (): Promise<ReplyView | null> => {
            try {
                return adaptReply(
                    await authenticatedApi.getData<unknown>(
                        `/replies/${encodeURIComponent(selectedReplyId!)}`,
                    ),
                );
            } catch (err) {
                // 404 (gone) and 403 (forbidden private prompt) both render
                // the same empty-state in the detail pane. Don't bubble as
                // errors — the deep-link was just stale.
                if (err instanceof ApiError && (err.status === 404 || err.status === 403)) {
                    return null;
                }
                throw err;
            }
        },
        // The reply view is stable for the lifetime of the page in nearly
        // all cases (status flips are pushed through the mutation cache).
        // Don't refetch on mount — `page.tsx` may have seeded the cache.
        refetchOnMount: false,
    });
    const selectedReply = inFeedReply ?? fallbackReplyQuery.data ?? null;

    // Deep links (`?replyId=`) and browser back/forward select a reply without
    // going through `handleSelectReply`. Keyed off the *resolved* reply, not the
    // id: `markRead` skips replies it can't find in cache, and a deep link past
    // the first feed page isn't cached until `fallbackReplyQuery` settles — so
    // keying off the id alone would fire once against an empty cache and never
    // run again.
    useEffect(() => {
        if (selectedReply) markRead(selectedReply.record.id);
    }, [selectedReply, markRead]);

    return (
        <WorkspaceLayout
            activeMobilePane={selectedReplyId ? 'detail' : 'list'}
            onEscape={selectedReplyId ? handleClearSelection : undefined}
            listPane={
                <ReplyFeedPanel
                    scrollRef={listScrollRef}
                    replies={replies}
                    promptsById={promptsById}
                    allPrompts={initialPrompts}
                    isLoading={isLoading}
                    isError={!isSearchMode && isFeedError}
                    onRetry={() => refetchFeed()}
                    isFetchingNextPage={isFetchingNextPage}
                    hasNextPage={hasNextPage}
                    onLoadMore={() => fetchNextPage()}
                    filters={filters}
                    onChangeFilters={handleChangeFilters}
                    selectedReplyId={selectedReplyId}
                    onSelectReply={handleSelectReply}
                    onStatusChange={handleStatusChange}
                    // Undo for the mark-on-select above. Selection survives it,
                    // like archive does: the row re-bolds in place and the open
                    // detail pane is the confirmation the action landed.
                    onMarkUnread={markUnread}
                    searchQuery={searchQuery}
                    highlightQuery={searchedQuery}
                    onSearchQueryChange={setSearchQuery}
                    isSearching={isSearching}
                    isSearchMode={isSearchMode}
                />
            }
            detailPane={
                <Suspense fallback={<DetailSkeleton />}>
                    <ReplyDetailPanel
                        reply={selectedReply}
                        onBack={handleClearSelection}
                        onStatusChange={handleStatusChange}
                        // R9: unlike the list row's pill, this is unconditional —
                        // single-prompt accounts get the context line too, since
                        // the detail pane is where a deep link can land cold.
                        // `undefined` when the prompt isn't in the map (deep link
                        // to a reply on a prompt outside `initialPrompts`); the
                        // panel falls back to a generic label and still links.
                        promptTitle={
                            selectedReply
                                ? promptsById.get(selectedReply.record.promptId)?.record.title
                                : undefined
                        }
                    />
                </Suspense>
            }
        />
    );
}

function DetailSkeleton() {
    return (
        <div className="h-full flex flex-col bg-background p-6 space-y-6">
            <div className="flex items-center gap-3">
                <Skeleton className="h-12 w-12 rounded-full" />
                <div className="space-y-2 flex-1">
                    <Skeleton className="h-5 w-32" />
                    <Skeleton className="h-4 w-48" />
                </div>
            </div>
            <Skeleton className="h-32 w-full rounded-xl" />
            <div className="space-y-2">
                <Skeleton className="h-4 w-full" />
                <Skeleton className="h-4 w-2/3" />
            </div>
        </div>
    );
}
