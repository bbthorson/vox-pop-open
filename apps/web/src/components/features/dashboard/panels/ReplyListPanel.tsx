'use client';

import React, { useState, useRef, useCallback, useEffect, useMemo, memo } from 'react';
import type { ReplyView, PromptView } from 'shared/types';
import { MessageSquare, ArrowLeft, Link as LinkIcon, Search, CheckSquare } from 'lucide-react';
import { EmptyState } from '@/components/ui/EmptyState';
import { cn } from '@/lib/utils';
import { PanelHeader } from '@/components/layout/PanelHeader';
import AudioPlayer from '@/components/audio/DynamicAudioPlayer';
import { Button } from '@/components/ui/button';
import { toast } from 'sonner';
import { ReplyList } from '../ReplyList';
import { PromptActionBar } from '../PromptActionBar';
import { BulkActionBar } from '../BulkActionBar';
import { SearchBar } from '../SearchBar';

type ReplyFilter = 'all' | 'unread' | 'archived';

interface ReplyListPanelProps {
    prompt: PromptView;
    replies: ReplyView[];
    selectedReplyId?: string;
    onSelectReply: (reply: ReplyView) => void;
    onBack?: () => void;
    showArchived?: boolean;
    onToggleArchived?: () => void;
    onStatusChange?: (replyId: string, status: 'live' | 'archived' | 'deleted') => void;
    // Bulk actions
    isMultiSelectMode?: boolean;
    selectedIds?: Set<string>;
    onToggleCheck?: (id: string) => void;
    onEnterMultiSelect?: () => void;
    onExitMultiSelect?: () => void;
    onSelectAll?: () => void;
    onDeselectAll?: () => void;
    onBulkMarkRead?: () => void;
    onBulkArchive?: () => void;
    onBulkDelete?: () => void;
    isBulkActionPending?: boolean;
    // Search
    searchQuery?: string;
    onSearchQueryChange?: (query: string) => void;
    isSearchActive?: boolean;
    onToggleSearch?: () => void;
    searchResults?: ReplyView[];
    isSearching?: boolean;
}

export const ReplyListPanel = memo(function ReplyListPanel({
    prompt,
    replies,
    selectedReplyId,
    onSelectReply,
    onBack,
    showArchived,
    onToggleArchived,
    onStatusChange,
    isMultiSelectMode,
    selectedIds,
    onToggleCheck,
    onEnterMultiSelect,
    onExitMultiSelect,
    onSelectAll,
    onDeselectAll,
    onBulkMarkRead,
    onBulkArchive,
    onBulkDelete,
    isBulkActionPending,
    searchQuery,
    onSearchQueryChange,
    isSearchActive,
    onToggleSearch,
    searchResults,
    isSearching,
}: ReplyListPanelProps) {
    const [playingId, setPlayingId] = useState<string | null>(null);
    const audioRef = useRef<HTMLAudioElement | null>(null);
    const [isDetailsOpen, setIsDetailsOpen] = useState(false);
    const [replyFilter, setReplyFilter] = useState<ReplyFilter>('all');

    const playingIdRef = useRef(playingId);
    playingIdRef.current = playingId;

    // When filter changes to 'archived', enable showing archived replies
    useEffect(() => {
        if (replyFilter === 'archived' && onToggleArchived && !showArchived) {
            onToggleArchived();
        }
    }, [replyFilter, onToggleArchived, showArchived]);

    // Cleanup audio on unmount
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
        const currentPlayingId = playingIdRef.current;

        if (currentPlayingId === reply.record.id) {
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

            const playPromise = audioRef.current.play();
            if (playPromise !== undefined) {
                playPromise.catch(error => {
                    if (error.name !== 'AbortError') {
                        console.error("Playback failed:", error);
                    }
                });
            }

            setPlayingId(reply.record.id);
        }
    }, []);

    const isActive = prompt.record.status === 'live';

    // Client-side filtering on the reply list
    const filteredReplies = useMemo(() => {
        if (replyFilter === 'unread') return replies.filter(r => !r.isRead);
        if (replyFilter === 'archived') return replies.filter(r => r.record.status === 'archived');
        return replies;
    }, [replies, replyFilter]);

    // Determine which replies to show: search results or filtered
    const displayReplies = isSearchActive && searchResults ? searchResults : filteredReplies;

    // Count for filter pills
    const unreadCount = replies.filter(r => !r.isRead).length;

    return (
        <div className="flex flex-col h-full bg-background w-full">
            {/* Header Bar — consistent h-12 */}
            <PanelHeader
                title="Replies"
                left={
                    <button
                        type="button"
                        onClick={onBack}
                        className="md:hidden p-1 -ml-1 rounded hover:bg-accent flex-shrink-0"
                        aria-label="Go back to prompts list"
                    >
                        <ArrowLeft className="h-4 w-4" />
                    </button>
                }
            />

            {/* Search Bar */}
            {isSearchActive && onSearchQueryChange && onToggleSearch && (
                <SearchBar
                    value={searchQuery ?? ''}
                    onChange={onSearchQueryChange}
                    onClose={onToggleSearch}
                    isSearching={isSearching}
                    resultCount={searchResults?.length}
                />
            )}

            <div className="flex-1 overflow-y-auto">
                {/* Prompt Info — title, description, actions grouped together */}
                {!isSearchActive && (
                    <div className="px-4 py-3 border-b border-border/50">
                        {/* Title row: title + actions inline */}
                        <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0 flex-1">
                                <h2 className="font-semibold text-sm line-clamp-1">{prompt.record.title}</h2>
                                {prompt.record.description && (
                                    <p className="text-xs text-muted-foreground mt-0.5 line-clamp-2">{prompt.record.description}</p>
                                )}
                            </div>
                            <PromptActionBar prompt={prompt} size="compact" />
                        </div>

                        {/* Meta row: reply count + audio toggle */}
                        <div className="flex items-center gap-2 text-xs text-muted-foreground mt-1">
                            <span>{replies.length} replies{!isActive && ' · Archived'}</span>
                            {prompt.record.audioUrl && (
                                <button
                                    type="button"
                                    onClick={() => setIsDetailsOpen(!isDetailsOpen)}
                                    className={cn(
                                        "text-xs hover:underline cursor-pointer",
                                        isDetailsOpen ? "text-primary" : "text-muted-foreground"
                                    )}
                                >
                                    {isDetailsOpen ? 'Hide audio' : 'Show audio'}
                                </button>
                            )}
                        </div>

                        {isDetailsOpen && prompt.record.audioUrl && (
                            <div className="animate-in slide-in-from-top-2 duration-200 mt-2">
                                <AudioPlayer
                                    audioUrl={prompt.record.audioUrl}
                                    peaks={prompt.record.waveformPeaks}
                                    key={prompt.record.id}
                                    mediaSession={{
                                        title: prompt.record.title,
                                        artist: prompt.author.displayName || prompt.author.handle || 'Vox Pop',
                                    }}
                                />
                            </div>
                        )}
                    </div>
                )}

                {/* Reply filter pills + search/select actions */}
                {!isSearchActive && replies.length > 0 && (
                    <div className="px-4 py-2 border-b border-border/50 flex items-center justify-between">
                        <div className="flex items-center gap-1">
                            {(['all', 'unread', 'archived'] as const).map((f) => (
                                <button
                                    type="button"
                                    key={f}
                                    onClick={() => setReplyFilter(f)}
                                    aria-pressed={replyFilter === f}
                                    className={cn(
                                        "px-2 py-0.5 rounded text-xs font-medium transition-colors capitalize",
                                        replyFilter === f
                                            ? "bg-primary text-primary-foreground"
                                            : "text-muted-foreground hover:bg-accent hover:text-foreground"
                                    )}
                                >
                                    {f}{f === 'unread' && unreadCount > 0 ? ` (${unreadCount})` : ''}
                                </button>
                            ))}
                        </div>
                        <div className="flex items-center gap-1">
                            {onToggleSearch && (
                                <button
                                    type="button"
                                    onClick={onToggleSearch}
                                    className="p-1 rounded hover:bg-accent text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                                    aria-label="Search replies"
                                    title="Search"
                                >
                                    <Search className="h-3.5 w-3.5" />
                                </button>
                            )}
                            {onEnterMultiSelect && !isMultiSelectMode && (
                                <button
                                    type="button"
                                    onClick={onEnterMultiSelect}
                                    className="p-1 rounded hover:bg-accent text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                                    aria-label="Select multiple replies"
                                    title="Select"
                                >
                                    <CheckSquare className="h-3.5 w-3.5" />
                                </button>
                            )}
                        </div>
                    </div>
                )}

                {/* Bulk Action Bar — inside scroll area, below prompt info and filters */}
                {isMultiSelectMode && onExitMultiSelect && onSelectAll && onDeselectAll && onBulkMarkRead && onBulkArchive && onBulkDelete && (
                    <BulkActionBar
                        selectedCount={selectedIds?.size ?? 0}
                        totalCount={displayReplies.length}
                        onSelectAll={() => onSelectAll()}
                        onDeselectAll={onDeselectAll}
                        onMarkRead={onBulkMarkRead}
                        onArchive={onBulkArchive}
                        onDelete={onBulkDelete}
                        onExit={onExitMultiSelect}
                        isPending={isBulkActionPending ?? false}
                    />
                )}

                {displayReplies.length === 0 ? (
                    <div className="flex flex-col items-center justify-center p-8 min-h-[50dvh]">
                        {isSearchActive ? (
                            <EmptyState
                                icon={Search}
                                title="No Results"
                                description={searchQuery && searchQuery.length >= 2
                                    ? `No replies match "${searchQuery}"`
                                    : "Type at least 2 characters to search"
                                }
                            />
                        ) : replyFilter !== 'all' ? (
                            <EmptyState
                                icon={MessageSquare}
                                title={`No ${replyFilter} replies`}
                                description={replyFilter === 'unread'
                                    ? "You've read all replies for this prompt."
                                    : "No archived replies for this prompt."
                                }
                            />
                        ) : (
                            <>
                                <EmptyState
                                    icon={MessageSquare}
                                    title="Share Your Prompt"
                                    description="Share the link with others to start receiving voice replies."
                                />
                                <Button
                                    variant="default"
                                    className="mt-4 gap-2"
                                    onClick={async () => {
                                        const handle = prompt.author?.handle || prompt.author?.id;
                                        const cleanHandle = handle.replace(/^@/, '');
                                        const url = `${window.location.origin}/${cleanHandle}/${prompt.record.id}`;
                                        await navigator.clipboard.writeText(url);
                                        toast.success("Link copied to clipboard");
                                    }}
                                >
                                    <LinkIcon className="h-4 w-4" />
                                    Share Prompt Link
                                </Button>
                            </>
                        )}
                    </div>
                ) : (
                    <ReplyList
                        replies={displayReplies}
                        selectedReplyId={selectedReplyId}
                        playingId={playingId}
                        onSelect={onSelectReply}
                        onTogglePlay={togglePlay}
                        onStatusChange={onStatusChange}
                        isMultiSelectMode={isMultiSelectMode}
                        selectedIds={selectedIds}
                        onToggleCheck={onToggleCheck}
                        highlightText={isSearchActive ? searchQuery : undefined}
                    />
                )}
            </div>
        </div>
    );
});
