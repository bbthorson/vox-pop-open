'use client';

import React, { useCallback, useState } from 'react';
import Link from 'next/link';
import { Inbox, Search, AlertCircle, Mic } from 'lucide-react';
import { toast } from 'sonner';
import { useQueryClient } from '@tanstack/react-query';
import { useAudioPlayback } from '@/hooks/use-audio-playback';
import { invalidateReplyCaches } from '@/hooks/reply-cache';
import { preferredAudioUrl } from '@/lib/reply-audio';
import { PanelHeader } from '@/components/layout/PanelHeader';
import { PanelFilter } from '@/components/layout/PanelFilter';
import { PanelSearch } from '@/components/layout/PanelSearch';
import { REPLY_VIEW_OPTIONS, type ReplyFeedView } from '@/config/dashboard-controls';
/*
 * The composed "View" filter — the (status × readStatus) matrix collapsed into
 * one 4-option Select, mirroring the People + Prompts tabs' "one filter"
 * header shape. The mapping lives in `shared/types/replies` because apps/mobile
 * renders the same picker (see that module's header). Power users can still hit
 * any (status, readStatus) combination via URL params (?status=&readStatus=),
 * which `dashboard/page.tsx` threads through to `RepliesTab`; the UI surface
 * exposes the canonical combos covering the high-value cases (what's new, the
 * default inbox, the archive, everything).
 */
import { replyViewFromFilters, replyViewToFilters } from 'shared/types/replies';
import { EmptyState } from '@vox-pop/ui/components/ui/EmptyState';
import { Chip } from '@vox-pop/ui/components/ui/chip';
import { Button } from '@vox-pop/ui/components/ui/button';
import { ListRowSkeleton } from '@/components/layout/PaneSkeleton';
import { useActiveOrgId } from '../active-org';
import { ReplyListItem } from '../ReplyListItem';
import type { ReplyView, PromptView } from 'shared/types/views';
import type { ReplyFeedFilters } from '@/hooks/use-reply-feed';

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
    onStatusChange?: (replyId: string, status: 'live' | 'archived') => void;
    onMarkUnread?: (replyId: string) => void;
    /**
     * Search query, owned by the parent (RepliesTab) so it can swap the
     * feed list for `/replies/search` results above the 2-char threshold.
     */
    searchQuery: string;
    /**
     * The query the shown results were fetched for (the debounced one). Result
     * text is highlighted with this, never with `searchQuery`, so the marks
     * always match the list. Falls back to `searchQuery` when not given.
     */
    highlightQuery?: string;
    onSearchQueryChange: (q: string) => void;
    /** True while the search hook has an in-flight request — shown in the empty-state. */
    isSearching?: boolean;
    /** True when the panel is rendering search results (vs feed pages). */
    isSearchMode?: boolean;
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
    onMarkUnread,
    searchQuery,
    highlightQuery,
    onSearchQueryChange,
    isSearching,
    isSearchMode,
}: ReplyFeedPanelProps) {
    // A new prompt made from an org's dashboard defaults to posting as the org.
    const activeOrgId = useActiveOrgId();
    // Playback (including failure handling and the shared-element staleness
    // guard) lives in `useAudioPlayback`, shared with the Prompts tab's panel.
    const queryClient = useQueryClient();
    const { playingId, toggle } = useAudioPlayback({
        // A reply's audio URL is signed and expires within the hour, so a tab
        // left open that long holds dead links. Refetch the replies on failure
        // so the next press plays from a fresh URL.
        onError: () => {
            toast.error('Playback failed');
            invalidateReplyCaches(queryClient);
        },
    });

    const togglePlay = useCallback(
        (reply: ReplyView, e?: React.MouseEvent) => {
            e?.stopPropagation();
            // `preferredAudioUrl` is also what `ReplyListItem` pre-warms on
            // hover — they must agree or the preload fetches bytes playback
            // never reads.
            toggle(reply.record.id, preferredAudioUrl(reply));
        },
        [toggle],
    );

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

    // Owned here, not inside PanelSearch, so the title and the View picker can
    // be genuinely unmounted while search is open — see PanelSearch's note.
    // Seeded open when the tab was deep-linked with a `?q=` already applied
    // (`RepliesTab`'s `initialSearchQuery`): the field has to show the query
    // that is visibly filtering the list.
    const [searchOpen, setSearchOpen] = useState(() => searchQuery.length > 0);

    const currentView = replyViewFromFilters(filters);
    const currentViewLabel =
        REPLY_VIEW_OPTIONS.find((o) => o.value === currentView)?.label ?? currentView;
    const hasActiveFilters =
        Boolean(filters.promptId) || filters.status !== 'live' || filters.readStatus !== 'all';

    // The prompt scope, if one is applied. It is set by clicking the pill on a
    // reply row, and until now that pill was also the ONLY way to clear it —
    // which worked right up until the filter stopped matching anything. Scope
    // the feed to a prompt, switch the View to one with no replies for it, and
    // every row disappears, taking every pill with it: the filter stayed on, the
    // URL kept carrying it, and the empty state said "adjust the filters above"
    // while the only control above was a View picker that could not touch it.
    // The chip below is the missing readout and the missing off switch.
    const activePrompt = filters.promptId ? promptsById.get(filters.promptId) ?? null : null;
    const clearPromptFilter = useCallback(
        () => onChangeFilters({ ...filters, promptId: null }),
        [filters, onChangeFilters],
    );
    // Multi-prompt accounts get an inline prompt pill on each reply row;
    // single-prompt users get a cleaner row (no redundant scope chip). Mirrors
    // the "show affordances only when the context is meaningful" principle.
    const showPromptPill = allPrompts.length > 1;

    return (
        <div className="flex flex-col h-full">
            {/*
              * No Sort control: oldest-first is not implementable at the BFF —
              * Antiphony has no `order` param, and forward cursor pagination over
              * a newest-first feed can't yield oldest-first without draining the
              * whole inbox. The control was removed rather than left as a dead
              * toggle. Restore it (with a sort option list in
              * `@/config/dashboard-controls`) once Antiphony's `GET /posts`
              * supports ordering. See tech-debt #9, archived to
              * docs/archive/tech-debt-resolved-2026H1.md.
              */}
            <PanelHeader
                title={searchOpen ? undefined : 'Inbox'}
                headingLevel="h1"
                left={
                    <PanelSearch
                        open={searchOpen}
                        onOpenChange={setSearchOpen}
                        value={searchQuery}
                        onChange={onSearchQueryChange}
                        label="Search Inbox"
                    />
                }
                right={
                    searchOpen ? undefined : (
                        <PanelFilter
                            control={{
                                id: 'reply-view-select',
                                label: 'View',
                                value: currentView,
                                onChange: (v) => onChangeFilters({ ...filters, ...replyViewToFilters(v as ReplyFeedView) }),
                                options: REPLY_VIEW_OPTIONS,
                            }}
                        />
                    )
                }
            />

            {/*
              * The scope strip: everything narrowing this list that is not
              * already visible as a header control.
              *
              * Opening search hides the View picker, but search is still scoped
              * by it — `RepliesTab` passes `status`/`readStatus` straight into
              * `useReplySearch`. Hiding the control while it keeps narrowing the
              * results would be a lie, so the scope comes back as text for
              * exactly as long as the picker is gone. The prompt chip is here
              * for a stronger version of the same reason: that filter has no
              * header control at all, in any state.
              */}
            {(isSearchMode || activePrompt || filters.promptId) && (
                <div
                    className="flex flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-border/50 px-4 py-1.5 text-xs text-muted-foreground"
                    aria-live="polite"
                    data-testid="reply-search-scope"
                >
                    {isSearchMode && (
                        <span>
                            {isSearching
                                ? 'Searching…'
                                : `${replies.length} ${replies.length === 1 ? 'result' : 'results'}`}
                            {' · '}
                            {currentViewLabel}
                        </span>
                    )}

                    {filters.promptId && (
                        <Chip
                            variant="removable"
                            onRemove={clearPromptFilter}
                            data-testid="reply-prompt-filter-chip"
                            // The whole chip is the clear control, so the label
                            // says what pressing it does rather than naming the
                            // prompt a second time.
                            removeLabel={
                                activePrompt
                                    ? `Clear prompt filter: ${activePrompt.record.title || '(untitled)'}`
                                    : 'Clear prompt filter'
                            }
                        >
                            {/* The prompt can be missing from the map when the
                                filter arrived on a deep link for a prompt that
                                is not in this viewer's list. Still clearable —
                                that case is exactly when being stuck hurts. */}
                            {activePrompt?.record.title || 'One prompt'}
                        </Chip>
                    )}
                </div>
            )}

            <div ref={scrollRef} className="flex-1 overflow-y-auto">
                {isLoading && replies.length === 0 ? (
                    <div aria-hidden="true">
                        {[1, 2, 3, 4].map((i) => (
                            <ListRowSkeleton key={i} />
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
                        {!isSearchMode && !hasActiveFilters && allPrompts.length === 0 ? (
                            <>
                                <EmptyState
                                    icon={Mic}
                                    title="Record your first prompt"
                                    description="Ask your audience a question — their voice replies will land right here."
                                    className="h-auto py-4"
                                />
                                <Button asChild data-testid="inbox-empty-new-prompt">
                                    <Link href={activeOrgId ? `/prompts/new?org=${encodeURIComponent(activeOrgId)}` : '/prompts/new'}>New prompt</Link>
                                </Button>
                            </>
                        ) : (
                            <>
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
                                            : filters.promptId
                                                ? 'This view has no replies for the prompt you filtered to. Clear the prompt filter above, or change the view.'
                                                : hasActiveFilters
                                                    ? 'Adjust the view above to see more.'
                                                    : 'Share a prompt to start receiving voice replies.'
                                    }
                                    className={!isSearchMode && !hasActiveFilters ? 'h-auto py-4' : undefined}
                                />
                                {!isSearchMode && !hasActiveFilters && (
                                    <Button variant="outline" size="sm" asChild data-testid="inbox-empty-view-prompts">
                                        <Link href="/?tab=prompts">View your prompts</Link>
                                    </Button>
                                )}
                            </>
                        )}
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
                                    onMarkUnread={onMarkUnread}
                                    promptTitle={showPromptPill ? (promptTitle || '(untitled)') : undefined}
                                    isPromptFilterActive={isScopedToThisPrompt}
                                    onFilterByPrompt={
                                        showPromptPill
                                            ? () => handleFilterByPrompt(promptId)
                                            : undefined
                                    }
                                    highlightText={isSearchMode ? (highlightQuery ?? searchQuery) : undefined}
                                />
                            );
                        })}
                        {/* Load-more is feed-only — the search endpoint returns a
                            single bounded result set. */}
                        {!isSearchMode && hasNextPage && onLoadMore && (
                            <div className="flex items-center justify-center py-4">
                                <Button
                                    variant="outline"
                                    size="sm"
                                    onClick={onLoadMore}
                                    disabled={isFetchingNextPage}
                                >
                                    {isFetchingNextPage ? 'Loading…' : 'Load more'}
                                </Button>
                            </div>
                        )}
                    </div>
                )}
            </div>
        </div>
    );
}
