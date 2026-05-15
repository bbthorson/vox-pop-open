'use client';

import React, { useCallback, useEffect, useMemo, useState, Suspense } from 'react';
import dynamic from 'next/dynamic';
import { TwoPaneLayout } from '@/components/layout/TwoPaneLayout';
import { ReplyFeedPanel } from './panels/ReplyFeedPanel';
import { ReplyFeedFilters } from './ReplyFeedFilters';
import {
    useReplyFeed,
    type ReplyFeedFilters as Filters,
    type FeedStatusFilter,
    type FeedReadFilter,
} from '@/hooks/use-reply-feed';
import { useReplyStatusMutation } from '@/hooks/use-reply-status';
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
     * filter-sheet's prompt picker. Avoids the hook owning a second fetch.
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
    const [selectedReplyId, setSelectedReplyId] = useState<string | null>(initialReplyId ?? null);
    const [isFiltersOpen, setIsFiltersOpen] = useState(false);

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
        replies,
        isLoading,
        isFetchingNextPage,
        hasNextPage,
        fetchNextPage,
    } = useReplyFeed(filters);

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
        (reply: ReplyView) => {
            setSelectedReplyId(reply.record.id);
            window.history.pushState(null, '', buildUrl({ replyId: reply.record.id }));
        },
        [buildUrl]
    );

    const handleClearSelection = useCallback(() => {
        setSelectedReplyId(null);
        window.history.pushState(null, '', buildUrl({ replyId: null }));
    }, [buildUrl]);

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

    // Sync state from URL on browser back/forward. Reads every filter the
    // forward path mirrors out, so navigating back/forward across filtered
    // views restores the matching state. Unknown values fall back to
    // defaults rather than throwing.
    useEffect(() => {
        const onPopState = () => {
            const sp = new URLSearchParams(window.location.search);
            const replyId = sp.get('replyId');
            const promptId = sp.get('promptId');
            const rawStatus = sp.get('status');
            const status: FeedStatusFilter =
                rawStatus === 'archived' || rawStatus === 'all' ? rawStatus : 'live';
            const rawRead = sp.get('readStatus');
            const readStatus: FeedReadFilter =
                rawRead === 'unread' || rawRead === 'read' ? rawRead : 'all';
            setSelectedReplyId(replyId);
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

    const selectedReply = replies.find((r) => r.record.id === selectedReplyId) ?? null;

    return (
        <>
            <TwoPaneLayout
                activeMobilePane={selectedReplyId ? 'detail' : 'list'}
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
                        onOpenFilters={() => setIsFiltersOpen(true)}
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
            <ReplyFeedFilters
                open={isFiltersOpen}
                onOpenChange={setIsFiltersOpen}
                filters={filters}
                onChange={handleChangeFilters}
                allPrompts={initialPrompts}
            />
        </>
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
