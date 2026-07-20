'use client';

import React, { useRef, useState, useCallback, useEffect } from 'react';
import { Inbox, Search, AlertCircle } from 'lucide-react';
import { PanelHeader } from '@/components/layout/PanelHeader';
import { ListControls } from '@/components/layout/ListControls';
import { REPLY_VIEW_OPTIONS, type ReplyFeedView } from '@/config/dashboard-controls';
import { EmptyState } from '@vox-pop/ui/components/ui/EmptyState';
import { Skeleton } from '@vox-pop/ui/components/ui/skeleton';
import { ReplyListItem } from '../ReplyListItem';
import type { ReplyView, PromptView } from 'shared/types/views';
import type {
    ReplyFeedFilters,
    FeedStatusFilter,
    FeedReadFilter,
} from '@/hooks/use-reply-feed';

interface ReplyFeedPanelProps {
    /** Ref to the scroll container — lets the parent reset scroll to top. */
    scrollRef?: React.Ref<HTMLDivElement>;
    replies: ReplyView[];
    /**
     * Lookup map for resolving the prompt-title chip on each reply row.
     * Built once in `RepliesTab` from the server-hydrated prompts list and
     * passed down so chip rendering is O(1) per row.
     */
    promptsById: Map<string, PromptView>;
    /**
     * Flat prompts array — powers the inline "Prompt" filter Select.
     */
    allPrompts: PromptView[];
    isLoading: boolean;
    /** True when the feed query failed — rendered distinctly from an empty result. */
    isError?: boolean;
    /** Retry handler for the error state. */
    onRetry?: () => void;
    isFetchingNextPage?: boolean;
    hasNextPage?: boolean;
    onLoadMore?: () => void;
    filters: ReplyFeedFilters;
    onChangeFilters: (next: ReplyFeedFilters) => void;
    selectedReplyId?: string | null;
    onSelectReply: (reply: ReplyView) => void;
    onStatusChange?: (replyId: string, status: 'live' | 'archived' | 'deleted') => void;
    /**
     * Search query, owned by the parent (RepliesTab) so it can swap the
     * feed list for `/replies/search` results above the 2-char threshold.
     */
    searchQuery: string;
    onSearchQueryChange: (q: string) => void;
    /** True while the search hook has an in-flight request — shown in the empty-state. */
    isSearching?: boolean;
    /** True when the panel is rendering search results (vs feed pages). */
    isSearchMode?: boolean;
}

/**
 * Reply search matches on a reply's `transcription`, and **nothing produces one
 * today**: the BFF doesn't opt into Antiphony transcription (its service hasn't
 * launched), and the enrichment-record fallback is filled by a producer that is
 * still a no-op stub. Both sources empty ⇒ the search predicate rejects every
 * reply for every query.
 *
 * The route is *correct*; its input is absent. So this is not a bug to fix here
 * — it's a promise not to make. A live box returning "No matches" is
 * indistinguishable from "you have no replies about that", which is a silently
 * wrong answer; a disabled box that says why is an honest one.
 *
 * **To re-enable:** flip this to `false` once transcripts actually land. That is
 * the whole revert — the search wiring below (`useReplySearch` in `RepliesTab`,
 * the `isSearchMode` branches) is untouched and still works.
 *
 * See docs/tech-debt.md § #12b (flipping this flag) and § #8 (the producer that
 * has to land first). Original #12 diagnosis is in
 * docs/archive/tech-debt-resolved-2026H1.md.
 */
const SEARCH_DISABLED_PENDING_TRANSCRIPTS = true;
const SEARCH_DISABLED_REASON = 'Search needs transcripts — coming soon';

/**
 * Composed "View" filter — collapses the old (status × readStatus) matrix into
 * a single 4-option Select that mirrors the People + Performance tabs' "one
 * filter" header shape. Power users can still hit any (status, readStatus)
 * combination via URL params (?status=&readStatus=), which `dashboard/page.tsx`
 * threads through to `RepliesTab`. The UI surface just exposes the canonical
 * combos that cover the high-value cases (what's new, the default inbox,
 * the archive, everything).
 */
function filtersToView(filters: ReplyFeedFilters): ReplyFeedView {
    if (filters.status === 'live' && filters.readStatus === 'unread') return 'unread';
    if (filters.status === 'archived') return 'archived';
    if (filters.status === 'all') return 'all';
    return 'live';
}

function viewToFilterPatch(view: ReplyFeedView): {
    status: FeedStatusFilter;
    readStatus: FeedReadFilter;
} {
    switch (view) {
        case 'unread':
            return { status: 'live', readStatus: 'unread' };
        case 'archived':
            return { status: 'archived', readStatus: 'all' };
        case 'all':
            return { status: 'all', readStatus: 'all' };
        case 'live':
        default:
            return { status: 'live', readStatus: 'all' };
    }
}

export function ReplyFeedPanel({
    scrollRef,
    replies,
    promptsById,
    allPrompts,
    isLoading,
    isError,
    onRetry,
    isFetchingNextPage,
    hasNextPage,
    onLoadMore,
    filters,
    onChangeFilters,
    selectedReplyId,
    onSelectReply,
    onStatusChange,
    searchQuery,
    onSearchQueryChange,
    isSearching,
    isSearchMode,
}: ReplyFeedPanelProps) {
    const [playingId, setPlayingId] = useState<string | null>(null);
    const audioRef = useRef<HTMLAudioElement | null>(null);
    const playingIdRef = useRef(playingId);
    playingIdRef.current = playingId;

    useEffect(() => {
        return () => {
            if (audioRef.current) {
                audioRef.current.pause();
                audioRef.current = null;
            }
        };
    }, []);

    const togglePlay = useCallback((reply: ReplyView, e?: React.MouseEvent) => {
        e?.stopPropagation();
        const current = playingIdRef.current;
        if (current === reply.record.id) {
            setPlayingId(null);
            if (audioRef.current) audioRef.current.pause();
        } else {
            // Defense in depth — `audioUrl` is required by ReplyRecordSchema,
            // but skip playback if a schema bypass ever lets an empty URL
            // through (an empty `src` resolves to the page URL and would fetch
            // the document as audio).
            if (!reply.record.audioUrl) return;
            if (!audioRef.current) {
                audioRef.current = new Audio();
            } else {
                audioRef.current.pause();
            }
            audioRef.current.src = reply.record.audioUrl;
            audioRef.current.onended = () => setPlayingId(null);
            const p = audioRef.current.play();
            if (p !== undefined) p.catch((err) => {
                if (err.name !== 'AbortError') console.error('Playback failed:', err);
            });
            setPlayingId(reply.record.id);
        }
    }, []);

    const handleFilterByPrompt = useCallback(
        (promptId: string) => {
            // Toggle: clicking the active filter clears it.
            onChangeFilters({
                ...filters,
                promptId: filters.promptId === promptId ? null : promptId,
            });
        },
        [filters, onChangeFilters],
    );

    const currentView = filtersToView(filters);
    const hasActiveFilters =
        Boolean(filters.promptId) || filters.status !== 'live' || filters.readStatus !== 'all';
    // Multi-prompt accounts get an inline prompt pill on each reply row;
    // single-prompt users get a cleaner row (no redundant scope chip). Mirrors
    // the "show affordances only when the context is meaningful" principle.
    const showPromptPill = allPrompts.length > 1;

    return (
        <div className="flex flex-col h-full">
            <PanelHeader
                title="Inbox"
                search={{
                    value: searchQuery,
                    onChange: onSearchQueryChange,
                    placeholder: 'Search replies…',
                    ariaLabel: 'Search replies',
                    disabled: SEARCH_DISABLED_PENDING_TRANSCRIPTS,
                    disabledReason: SEARCH_DISABLED_REASON,
                }}
            />

            {/*
              * No Sort control: oldest-first is not implementable at the BFF —
              * Antiphony has no `order` param, and forward cursor pagination over
              * a newest-first feed can't yield oldest-first without draining the
              * whole inbox. The control was removed rather than left as a dead
              * toggle. Restore it (with REPLY_SORT_OPTIONS) once Antiphony's
              * `GET /posts` supports ordering. See docs/tech-debt.md #9.
              */}
            <ListControls
                filter={{
                    id: 'reply-view-select',
                    label: 'View',
                    value: currentView,
                    onChange: (v) => onChangeFilters({ ...filters, ...viewToFilterPatch(v as ReplyFeedView) }),
                    options: REPLY_VIEW_OPTIONS,
                }}
            />

            <div ref={scrollRef} className="flex-1 overflow-y-auto">
                {isLoading && replies.length === 0 ? (
                    <div className="p-4 space-y-3">
                        {[1, 2, 3, 4].map((i) => (
                            <Skeleton key={i} className="h-16 w-full rounded-lg" />
                        ))}
                    </div>
                ) : isError && replies.length === 0 ? (
                    <div className="flex flex-col items-center justify-center p-8 min-h-[50dvh]">
                        <EmptyState
                            icon={AlertCircle}
                            title="Couldn't load replies"
                            description="Something went wrong loading your inbox."
                            {...(onRetry ? { action: { label: 'Try again', onClick: onRetry } } : {})}
                        />
                    </div>
                ) : replies.length === 0 ? (
                    <div className="flex flex-col items-center justify-center p-8 min-h-[50dvh]">
                        <EmptyState
                            icon={isSearchMode ? Search : Inbox}
                            title={
                                isSearchMode
                                    ? isSearching
                                        ? 'Searching…'
                                        : 'No matches'
                                    : hasActiveFilters
                                        ? 'No matching replies'
                                        : 'No replies yet'
                            }
                            description={
                                isSearchMode
                                    ? 'Try a different search term.'
                                    : hasActiveFilters
                                        ? 'Adjust the filters above to see more.'
                                        : 'Share a prompt to start receiving voice replies.'
                            }
                        />
                    </div>
                ) : (
                    <div>
                        {replies.map((reply, index) => {
                            const promptId = reply.record.promptId;
                            const promptTitle =
                                promptsById.get(promptId)?.record.title ?? 'Unknown prompt';
                            const isScopedToThisPrompt = filters.promptId === promptId;
                            return (
                                <ReplyListItem
                                    key={reply.record.id}
                                    reply={reply}
                                    index={index}
                                    isSelected={selectedReplyId === reply.record.id}
                                    isPlaying={playingId === reply.record.id}
                                    onSelect={onSelectReply}
                                    onTogglePlay={togglePlay}
                                    onStatusChange={onStatusChange}
                                    promptTitle={showPromptPill ? (promptTitle || '(untitled)') : undefined}
                                    isPromptFilterActive={isScopedToThisPrompt}
                                    onFilterByPrompt={
                                        showPromptPill
                                            ? () => handleFilterByPrompt(promptId)
                                            : undefined
                                    }
                                    highlightText={isSearchMode ? searchQuery : undefined}
                                />
                            );
                        })}
                        {/* Load-more is feed-only — the search endpoint returns a
                            single bounded result set. */}
                        {!isSearchMode && hasNextPage && onLoadMore && (
                            <div className="flex items-center justify-center py-4">
                                <button
                                    type="button"
                                    onClick={onLoadMore}
                                    disabled={isFetchingNextPage}
                                    className="rounded-md border border-border px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-wait"
                                >
                                    {isFetchingNextPage ? 'Loading…' : 'Load more'}
                                </button>
                            </div>
                        )}
                    </div>
                )}
            </div>
        </div>
    );
}
