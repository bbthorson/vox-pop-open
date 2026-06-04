'use client';

import React, { useRef, useState, useCallback, useEffect } from 'react';
import { Inbox, Search } from 'lucide-react';
import { PanelHeader } from '@/components/layout/PanelHeader';
import { PanelControls } from '@/components/layout/PanelControls';
import { Input } from '@/components/ui/input';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import { EmptyState } from '@/components/ui/EmptyState';
import { Skeleton } from '@/components/ui/skeleton';
import { ReplyListItem } from '../ReplyListItem';
import type { ReplyView, PromptView } from 'shared/types';
import { getAudioProxyUrl } from '@/config/dashboard';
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
 * Composed "View" filter — collapses the old (status × readStatus) matrix into
 * a single 4-option Select that mirrors the People + Performance tabs' "one
 * filter" header shape. Power users can still hit any (status, readStatus)
 * combination via URL params (?status=&readStatus=), which `dashboard/page.tsx`
 * threads through to `RepliesTab`. The UI surface just exposes the canonical
 * combos that cover the high-value cases (what's new, the default inbox,
 * the archive, everything).
 */
type FeedView = 'unread' | 'live' | 'archived' | 'all';

const VIEW_OPTIONS: { value: FeedView; label: string }[] = [
    { value: 'unread', label: 'Unread' },
    { value: 'live', label: 'Live' },
    { value: 'archived', label: 'Archived' },
    { value: 'all', label: 'All' },
];

function filtersToView(filters: ReplyFeedFilters): FeedView {
    if (filters.status === 'live' && filters.readStatus === 'unread') return 'unread';
    if (filters.status === 'archived') return 'archived';
    if (filters.status === 'all') return 'all';
    return 'live';
}

function viewToFilterPatch(view: FeedView): {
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
            // through (would otherwise produce a network request to
            // `/api/v1/audio?url=`).
            if (!reply.record.audioUrl) return;
            if (!audioRef.current) {
                audioRef.current = new Audio();
            } else {
                audioRef.current.pause();
            }
            audioRef.current.src = getAudioProxyUrl(reply.record.audioUrl);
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
            <PanelHeader title="Inbox" />

            <PanelControls>
                <div className="relative flex-1">
                    <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
                    <Input
                        placeholder="Search replies…"
                        value={searchQuery}
                        onChange={(e) => onSearchQueryChange(e.target.value)}
                        className="pl-7 h-8"
                        aria-label="Search replies"
                    />
                </div>
                {/* Single "View" Select mirrors the People + Performance
                    tabs' header shape (search + one filter). Composes the
                    (status × readStatus) matrix into 4 canonical views.
                    Prompt-scope filter dropped from the header — users
                    toggle prompt scope by clicking the prompt-pill on any
                    reply row. */}
                <div className="flex items-center gap-1.5 shrink-0">
                    <label htmlFor="reply-view-select" className="text-xs text-muted-foreground select-none">View</label>
                    <Select
                        value={currentView}
                        onValueChange={(v) =>
                            onChangeFilters({ ...filters, ...viewToFilterPatch(v as FeedView) })
                        }
                    >
                    <SelectTrigger id="reply-view-select" className="h-8 w-32" aria-label="View">
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        {VIEW_OPTIONS.map((opt) => (
                            <SelectItem key={opt.value} value={opt.value}>
                                {opt.label}
                            </SelectItem>
                        ))}
                    </SelectContent>
                    </Select>
                </div>
            </PanelControls>

            <div ref={scrollRef} className="flex-1 overflow-y-auto">
                {isLoading && replies.length === 0 ? (
                    <div className="p-4 space-y-3">
                        {[1, 2, 3, 4].map((i) => (
                            <Skeleton key={i} className="h-16 w-full rounded-lg" />
                        ))}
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
