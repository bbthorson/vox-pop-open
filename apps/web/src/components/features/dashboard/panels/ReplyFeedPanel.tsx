'use client';

import React, { useMemo, useRef, useState, useCallback, useEffect } from 'react';
import { Filter, Inbox, MessageSquare, Search } from 'lucide-react';
import { cn } from '@/lib/utils';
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
import { RemovableChip } from '@/components/ui/removable-chip';
import { EmptyState } from '@/components/ui/EmptyState';
import { Skeleton } from '@/components/ui/skeleton';
import { ReplyListItem } from '../ReplyListItem';
import type { ReplyView, PromptView } from 'shared/types';
import type { ReplyFeedFilters } from '@/hooks/use-reply-feed';

interface ReplyFeedPanelProps {
    replies: ReplyView[];
    /**
     * Lookup map for resolving the prompt-title chip on each reply row.
     * Built once in `RepliesTab` from the server-hydrated prompts list and
     * passed down so chip rendering is O(1) per row.
     */
    promptsById: Map<string, PromptView>;
    /**
     * Flat prompts array — passed through to the filter sheet for its
     * "Filter by prompt" picker. Not consumed by the panel itself beyond
     * forwarding to the chip-resolver.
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
    onOpenFilters: () => void;
}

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
    onOpenFilters,
}: ReplyFeedPanelProps) {
    const [playingId, setPlayingId] = useState<string | null>(null);
    const [query, setQuery] = useState('');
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

    const activeChips = useMemo(() => {
        const chips: { key: string; label: string; clear: () => void }[] = [];
        if (filters.promptId) {
            const p = allPrompts.find((x) => x.record.id === filters.promptId);
            chips.push({
                key: 'prompt',
                label: `Prompt: ${p?.record.title ?? 'Selected prompt'}`,
                clear: () => onChangeFilters({ ...filters, promptId: null }),
            });
        }
        if (filters.status !== 'live') {
            chips.push({
                key: 'status',
                label: `Status: ${filters.status}`,
                clear: () => onChangeFilters({ ...filters, status: 'live' }),
            });
        }
        if (filters.readStatus !== 'all') {
            chips.push({
                key: 'read',
                label: filters.readStatus === 'unread' ? 'Unread only' : 'Read only',
                clear: () => onChangeFilters({ ...filters, readStatus: 'all' }),
            });
        }
        return chips;
    }, [filters, allPrompts, onChangeFilters]);

    const replyCountLabel = isLoading
        ? '…'
        : `${replies.length} ${replies.length === 1 ? 'reply' : 'replies'}`;

    return (
        <div className="flex flex-col h-full bg-background w-full">
            <PanelHeader
                title="Inbox"
                right={
                    <button
                        type="button"
                        onClick={onOpenFilters}
                        className={cn(
                            'inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium transition-colors cursor-pointer',
                            activeChips.length > 0
                                ? 'bg-primary/10 text-primary hover:bg-primary/15'
                                : 'text-muted-foreground hover:bg-accent hover:text-foreground'
                        )}
                        aria-label="Open filters"
                    >
                        <Filter className="h-3.5 w-3.5" />
                        Filter
                        {activeChips.length > 0 && (
                            <span className="ml-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-xs font-semibold text-primary-foreground">
                                {activeChips.length}
                            </span>
                        )}
                    </button>
                }
            />

            <PanelControls>
                <div className="relative flex-1">
                    <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
                    <Input
                        placeholder="Search replies…"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        className="pl-7 h-8"
                        aria-label="Search replies"
                    />
                </div>
                {/* Replies sort is currently locked to reverse-chronological server-side.
                    The disabled dropdown keeps visual parity with Performance/People while
                    we wait on the search/filter rework that the PanelControls TODO covers. */}
                <Select value="reverse" disabled>
                    <SelectTrigger
                        className="h-8 w-[160px]"
                        aria-label="Sort by"
                        title="More sort options coming soon"
                    >
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        <SelectItem value="reverse">Reverse chronological</SelectItem>
                    </SelectContent>
                </Select>
            </PanelControls>

            <div className="px-4 py-2 border-b border-border/50 flex items-center justify-between text-xs text-muted-foreground">
                <span>{replyCountLabel}</span>
                <span>Reverse chronological</span>
            </div>

            {activeChips.length > 0 && (
                <div className="px-4 py-2 border-b border-border/50 flex flex-wrap gap-1.5">
                    {activeChips.map((chip) => (
                        <RemovableChip
                            key={chip.key}
                            label={chip.label}
                            onRemove={chip.clear}
                        />
                    ))}
                </div>
            )}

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
                            icon={activeChips.length > 0 ? Filter : Inbox}
                            title={activeChips.length > 0 ? 'No matching replies' : 'No replies yet'}
                            description={
                                activeChips.length > 0
                                    ? 'Adjust or clear the filters to see more.'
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
                                <div key={reply.record.id} className="relative">
                                    {/* Prompt-title chip — anchors each reply to its source
                                        prompt. Click toggles a prompt-scope filter on the feed. */}
                                    <button
                                        type="button"
                                        onClick={() =>
                                            onChangeFilters({
                                                ...filters,
                                                promptId: isScopedToThisPrompt ? null : promptId,
                                            })
                                        }
                                        className={cn(
                                            'absolute left-4 top-2 z-10 inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium uppercase tracking-wide transition-colors cursor-pointer',
                                            isScopedToThisPrompt
                                                ? 'bg-primary/15 text-primary hover:bg-primary/20'
                                                : 'bg-muted text-muted-foreground hover:bg-accent hover:text-foreground',
                                        )}
                                        aria-label={`Filter to prompt: ${promptTitle}`}
                                        title={promptTitle}
                                    >
                                        <MessageSquare className="h-2.5 w-2.5" />
                                        <span className="max-w-[180px] truncate">{promptTitle}</span>
                                    </button>
                                    <div className="pt-5">
                                        <ReplyListItem
                                            reply={reply}
                                            index={index}
                                            isSelected={selectedReplyId === reply.record.id}
                                            isPlaying={playingId === reply.record.id}
                                            onSelect={onSelectReply}
                                            onTogglePlay={togglePlay}
                                            onStatusChange={onStatusChange}
                                        />
                                    </div>
                                </div>
                            );
                        })}
                        {/* Load-more affordance. Bare button for now; an
                            intersection-observer-driven autoload can layer on
                            top later without changing the panel's contract. */}
                        {hasNextPage && onLoadMore && (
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
