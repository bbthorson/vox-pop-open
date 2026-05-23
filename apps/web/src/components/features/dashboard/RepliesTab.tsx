'use client';

import React, { useCallback, useEffect, useMemo, useState, Suspense } from 'react';
import dynamic from 'next/dynamic';
import { useQuery } from '@tanstack/react-query';
import { WorkspaceLayout } from '@/components/layout/WorkspaceLayout';
import { ReplyFeedPanel } from './panels/ReplyFeedPanel';
import {
    useReplyFeed,
    type ReplyFeedFilters as Filters,
    type FeedStatusFilter,
    type FeedReadFilter,
} from '@/hooks/use-reply-feed';
import { useReplySearch } from '@/hooks/use-reply-search';
import { useReplyStatusMutation } from '@/hooks/use-reply-status';
import { useUrlSyncedSelection } from '@/hooks/use-url-synced-selection';
import { useAuth } from '@/components/auth/FirebaseAuthProvider';
import { ApiError } from '@/lib/api/client';
import { Skeleton } from '@/components/ui/skeleton';
import type { PromptView, ReplyView } from 'shared/types';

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
     * Prompts list passed down from the dashboard's server-side fetch. Used
     * to resolve the prompt-title chip on each reply row and to populate the
     * filter Selects' prompt picker. Avoids the hook owning a second fetch.
     */
    initialPrompts: PromptView[];
}

const FILTERS_LS_KEY = 'voxpop:replies-feed-filters';

function readPersistedFilters(): Filters | null {
    if (typeof window === 'undefined') return null;
    try {
        const raw = window.localStorage.getItem(FILTERS_LS_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (
            parsed &&
            typeof parsed === 'object' &&
            ['live', 'archived', 'all'].includes(parsed.status) &&
            ['all', 'read', 'unread'].includes(parsed.readStatus)
        ) {
            return {
                promptId: typeof parsed.promptId === 'string' ? parsed.promptId : null,
                status: parsed.status,
                readStatus: parsed.readStatus,
            };
        }
    } catch {
        // ignore — fall through to default
    }
    return null;
}

const DEFAULT_FILTERS: Filters = {
    promptId: null,
    status: 'live',
    readStatus: 'all',
};

export function RepliesTab({
    initialReplyId,
    initialPromptId,
    initialStatus,
    initialReadStatus,
    initialPrompts,
}: RepliesTabProps) {
    // Filters: hydrate from URL (via SSR-passed props) → localStorage →
    // default, in that order. The URL wins because a shared deep-link is an
    // explicit "open this view"; localStorage is a "remember where I was"
    // nicety; default is the cold start.
    //
    // (PR 2 will move to URL-only — see specs/decoupling-migration.md for the
    // hydration-pattern cleanup that drops localStorage.)
    const [filters, setFilters] = useState<Filters>(() => {
        const hasUrlFilter = Boolean(initialPromptId) || initialStatus !== undefined || initialReadStatus !== undefined;
        if (hasUrlFilter) {
            return {
                promptId: initialPromptId ?? null,
                status: initialStatus ?? 'live',
                readStatus: initialReadStatus ?? 'all',
            };
        }
        return readPersistedFilters() ?? DEFAULT_FILTERS;
    });
    // Selection uses the shared URL-sync hook (push-based, popstate-listening,
    // other params preserved). Filters keep bespoke handling below because
    // they're multi-param with localStorage backing.
    const [selectedReplyId, setSelectedReplyId] = useUrlSyncedSelection('replyId', initialReplyId ?? null);

    // Search query is owned here so it can be threaded into both the panel's
    // Input and the `useReplySearch` hook below — and into ReplyListItem for
    // result-text highlighting.
    const [searchQuery, setSearchQuery] = useState('');

    // Persist filters across visits.
    useEffect(() => {
        if (typeof window === 'undefined') return;
        try {
            window.localStorage.setItem(FILTERS_LS_KEY, JSON.stringify(filters));
        } catch {
            // localStorage quota or disabled — fine to ignore for a UX nicety
        }
    }, [filters]);

    const {
        replies: feedReplies,
        isLoading: isFeedLoading,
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

    const buildUrl = useCallback((params: Record<string, string | null>) => {
        const sp = new URLSearchParams(window.location.search);
        sp.set('tab', 'replies');
        for (const [k, v] of Object.entries(params)) {
            if (v === null || v === '') sp.delete(k);
            else sp.set(k, v);
        }
        return `/dashboard?${sp.toString()}`;
    }, []);

    const handleChangeFilters = useCallback(
        (next: Filters) => {
            setFilters(next);
            // Mirror non-default filter values to the URL so the resulting
            // view is shareable / bookmarkable. Defaults (`status=live`,
            // `readStatus=all`) are omitted to keep the URL clean for the
            // common landing case.
            window.history.replaceState(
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

    const handleSelectReply = useCallback(
        (reply: ReplyView) => setSelectedReplyId(reply.record.id),
        [setSelectedReplyId],
    );

    const handleClearSelection = useCallback(
        () => setSelectedReplyId(null),
        [setSelectedReplyId],
    );

    const handleStatusChange = useCallback(
        (replyId: string, status: 'live' | 'archived' | 'deleted') => {
            statusMutation.mutate({ replyId, status });
            if (status === 'deleted' && selectedReplyId === replyId) {
                // Use handleClearSelection so URL `?replyId=` is cleared
                // alongside state. Just nulling the state leaves a dangling
                // URL param that points at a now-deleted reply, which
                // re-selects it on refresh and renders an empty detail.
                handleClearSelection();
            }
        },
        [statusMutation, selectedReplyId, handleClearSelection],
    );

    // Sync filter state from URL on browser back/forward. Selection sync is
    // handled by `useUrlSyncedSelection` above; this listener only reads
    // filters. Unknown values fall back to defaults rather than throwing.
    useEffect(() => {
        const onPopState = () => {
            const sp = new URLSearchParams(window.location.search);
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
    const { authenticatedApi } = useAuth();
    const fallbackReplyQuery = useQuery({
        queryKey: ['reply', selectedReplyId],
        // Only fetch when (a) an id is selected and (b) it's not already in
        // the loaded feed pages. Avoids a redundant round-trip for the
        // common case of selecting a reply visible in the list.
        enabled: Boolean(selectedReplyId) && !inFeedReply,
        queryFn: async (): Promise<ReplyView | null> => {
            try {
                return await authenticatedApi.getData<ReplyView>(
                    `/replies/${encodeURIComponent(selectedReplyId!)}`,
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

    return (
        <WorkspaceLayout
            activeMobilePane={selectedReplyId ? 'detail' : 'list'}
            onEscape={selectedReplyId ? handleClearSelection : undefined}
            listPane={
                <ReplyFeedPanel
                    replies={replies}
                    promptsById={promptsById}
                    allPrompts={initialPrompts}
                    isLoading={isLoading}
                    isFetchingNextPage={isFetchingNextPage}
                    hasNextPage={hasNextPage}
                    onLoadMore={() => fetchNextPage()}
                    filters={filters}
                    onChangeFilters={handleChangeFilters}
                    selectedReplyId={selectedReplyId}
                    onSelectReply={handleSelectReply}
                    onStatusChange={handleStatusChange}
                    searchQuery={searchQuery}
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
