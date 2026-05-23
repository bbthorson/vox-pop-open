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
import type {
    ReplyFeedFilters,
    FeedStatusFilter,
    FeedReadFilter,
} from '@/hooks/use-reply-feed';

interface ReplyFeedPanelProps {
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

const STATUS_OPTIONS: { value: FeedStatusFilter; label: string }[] = [
    { value: 'live', label: 'Live' },
    { value: 'archived', label: 'Archived' },
    { value: 'all', label: 'All statuses' },
];

const READ_OPTIONS: { value: FeedReadFilter; label: string }[] = [
    { value: 'all', label: 'All' },
    { value: 'unread', label: 'Unread' },
    { value: 'read', label: 'Read' },
];

// Sentinel value for the "All prompts" entry. Shadcn Select disallows empty-string
// values, so we use a non-colliding string and translate to `null` on change.
const ALL_PROMPTS_SENTINEL = '__all__';

export function ReplyFeedPanel({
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

    const hasActiveFilters =
        Boolean(filters.promptId) || filters.status !== 'live' || filters.readStatus !== 'all';

    return (
        <div className="flex flex-col h-full bg-background w-full">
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
                {/* Three inline Selects mirror the People/Performance shape:
                    PanelControls is one flex row of [search][filter…]. Sort is
                    server-locked to reverse-chrono so we have no Sort Select to
                    pair with these. */}
                <Select
                    value={filters.status}
                    onValueChange={(v) =>
                        onChangeFilters({ ...filters, status: v as FeedStatusFilter })
                    }
                >
                    <SelectTrigger className="h-8 w-28" aria-label="Filter by status">
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        {STATUS_OPTIONS.map((opt) => (
                            <SelectItem key={opt.value} value={opt.value}>
                                {opt.label}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
                <Select
                    value={filters.readStatus}
                    onValueChange={(v) =>
                        onChangeFilters({ ...filters, readStatus: v as FeedReadFilter })
                    }
                >
                    <SelectTrigger className="h-8 w-24" aria-label="Filter by read state">
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        {READ_OPTIONS.map((opt) => (
                            <SelectItem key={opt.value} value={opt.value}>
                                {opt.label}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
                <Select
                    value={filters.promptId ?? ALL_PROMPTS_SENTINEL}
                    onValueChange={(v) =>
                        onChangeFilters({
                            ...filters,
                            promptId: v === ALL_PROMPTS_SENTINEL ? null : v,
                        })
                    }
                >
                    <SelectTrigger className="h-8 w-40" aria-label="Filter by prompt">
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        <SelectItem value={ALL_PROMPTS_SENTINEL}>All prompts</SelectItem>
                        {allPrompts.map((p) => (
                            <SelectItem key={p.record.id} value={p.record.id}>
                                {p.record.title || '(untitled)'}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
            </PanelControls>

            <div className="flex-1 overflow-y-auto">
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
                                    promptTitle={promptTitle}
                                    isPromptFilterActive={isScopedToThisPrompt}
                                    onFilterByPrompt={() => handleFilterByPrompt(promptId)}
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
