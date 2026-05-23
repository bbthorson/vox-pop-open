import { memo, useState, useRef, useCallback, Fragment } from 'react';
import type { ReplyView } from 'shared/types';
import { MessageSquare, Play, Pause, TrendingUp, CheckSquare } from 'lucide-react';
import { formatDistanceToNow } from 'date-fns';
import { cn, formatDuration } from '@/lib/utils';
import { getInitials } from '@/lib/utils/get-initials';
import { Badge } from '@/components/ui/badge';
import { DashboardListRow } from '@/components/layout/DashboardListRow';
import { ReplyListItemMenu } from './ReplyListItemMenu';
import { TIMING } from '@/config/timing';
import { getAudioProxyUrl } from '@/config/dashboard';
import Link from 'next/link';

interface ReplyListItemProps {
    reply: ReplyView;
    index: number;
    isSelected: boolean;
    isPlaying: boolean;
    onSelect: (reply: ReplyView) => void;
    onTogglePlay: (reply: ReplyView, e?: React.MouseEvent) => void;
    onStatusChange?: (replyId: string, status: 'live' | 'archived' | 'deleted') => void;
    isMultiSelectMode?: boolean;
    isChecked?: boolean;
    onToggleCheck?: (id: string) => void;
    highlightText?: string;
    /**
     * Optional prompt-title badge. When provided, renders a small inline
     * badge in the row's title row beside the author handle — replaces the
     * old absolutely-positioned chip overlay (which broke visual parity
     * with the People + Performance list rows).
     */
    promptTitle?: string;
    /** True when the feed is currently scoped to this row's prompt. */
    isPromptFilterActive?: boolean;
    /** Click handler for the prompt badge (toggles feed scope to/from this prompt). */
    onFilterByPrompt?: () => void;
}

function HighlightedText({ text, highlight }: { text: string; highlight: string }) {
    if (!highlight || highlight.length < 2) return <>{text}</>;

    const regex = new RegExp(`(${highlight.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
    const parts = text.split(regex);

    return (
        <>
            {parts.map((part, i) =>
                regex.test(part) ? (
                    <mark key={i} className="bg-primary/20 text-foreground rounded-sm px-0.5">{part}</mark>
                ) : (
                    <Fragment key={i}>{part}</Fragment>
                )
            )}
        </>
    );
}

export const ReplyListItem = memo(function ReplyListItem({
    reply,
    index,
    isSelected,
    isPlaying,
    onSelect,
    onTogglePlay,
    onStatusChange,
    isMultiSelectMode,
    isChecked,
    onToggleCheck,
    highlightText,
    promptTitle,
    isPromptFilterActive = false,
    onFilterByPrompt,
}: ReplyListItemProps) {
    const handle = reply.author.handle || reply.author.phoneNumber || 'Anonymous';
    const initial = getInitials(handle, 1);
    const isArchived = reply.record.status === 'archived';

    const delay = Math.min(index * TIMING.ANIMATION.STAGGER_STEP, TIMING.ANIMATION.STAGGER_MAX);

    // Menu open state is lifted to this component (vs encapsulated in the
    // menu) because the row needs to apply `z-30` while the dropdown is open
    // — otherwise sibling rows paint above the dropdown.
    const [menuOpen, setMenuOpen] = useState(false);
    const preloadedRef = useRef(false);

    // Pre-warm the audio proxy cache on hover so playback starts faster
    const preloadAudio = useCallback(() => {
        if (preloadedRef.current || !reply.record.audioUrl) return;
        preloadedRef.current = true;
        const url = getAudioProxyUrl(reply.record.enhancedAudioUrl || reply.record.audioUrl);
        fetch(url, { credentials: 'same-origin', redirect: 'manual' }).catch(() => { });
    }, [reply.record.audioUrl, reply.record.enhancedAudioUrl]);

    const handleRowSelect = () => {
        if (isMultiSelectMode && onToggleCheck) {
            onToggleCheck(reply.record.id);
        } else {
            onSelect(reply);
        }
    };

    // Sized to match PeopleListPanel's Avatar (h-9 w-9) so the two list
    // panels with left slots have aligned text baselines.
    const leftSlot = isMultiSelectMode ? (
        <div className={cn(
            "h-9 w-9 rounded flex items-center justify-center border-2 transition-colors",
            isChecked
                ? "bg-primary border-primary text-primary-foreground"
                : "border-muted-foreground/40 text-transparent hover:border-primary/60"
        )}>
            <CheckSquare className="h-4 w-4" />
        </div>
    ) : (
        <div className={cn(
            "h-9 w-9 rounded-full flex items-center justify-center font-semibold text-xs",
            isSelected
                ? "bg-primary text-primary-foreground"
                : "bg-primary/10 text-primary"
        )}>
            {initial}
        </div>
    );

    // Coerce createdAt to a Date and guard against invalid values.
    // FirestoreTimestampSchema's `z.string()` branch transforms via `new Date(str)`,
    // which produces an Invalid Date for malformed strings. date-fns'
    // `formatDistanceToNow(invalid)` throws RangeError — that was the most
    // likely SSR crash culprit on the Replies tab (rendered eagerly only when
    // the feed cache is seeded, i.e. on direct /dashboard or ?tab=replies loads).
    const createdAtDate = reply.record.createdAt instanceof Date
        ? reply.record.createdAt
        : new Date(reply.record.createdAt as string | number);
    // Truthiness check catches null/undefined/empty-string — `new Date(null)`
    // returns the epoch (Jan 1 1970) with a non-NaN getTime(), so the NaN
    // guard alone would let missing timestamps through as "55 years ago".
    const hasValidCreatedAt = !!reply.record.createdAt && !Number.isNaN(createdAtDate.getTime());

    // Pass only the handle (Link or span) as `title` — the primitive wraps
    // it in its own `text-sm font-medium` span. Inline metadata (unread dot,
    // timestamp, status badges) goes in `titleBadges`, which renders as
    // siblings inside the primitive's title row without being clamped by
    // the title wrapper's line-clamp-1.
    const title = reply.author.handle ? (
        <Link
            href={`/dashboard?tab=people&person=${encodeURIComponent(reply.author.handle)}`}
            className={cn(
                "hover:underline",
                !reply.isRead ? "font-semibold text-foreground" : "text-foreground/90"
            )}
            onClick={(e) => e.stopPropagation()}
        >
            {handle}
        </Link>
    ) : (
        <span className={cn(
            !reply.isRead ? "font-semibold text-foreground" : "text-foreground/90"
        )}>
            {handle}
        </span>
    );

    const titleBadges = (
        <>
            {!reply.isRead && (
                <span
                    className="w-2 h-2 rounded-full bg-primary flex-shrink-0"
                    title="New"
                    aria-label="Unread"
                />
            )}
            {/* Prompt-title chip — anchors each reply to its source prompt.
                Click toggles a prompt-scope filter on the feed. Sits inline
                with the other title badges instead of as an absolute overlay
                so the row's layout matches People/Performance rows. */}
            {promptTitle && onFilterByPrompt && (
                <button
                    type="button"
                    onClick={(e) => {
                        e.stopPropagation();
                        onFilterByPrompt();
                    }}
                    className={cn(
                        'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium transition-colors cursor-pointer max-w-[160px] flex-shrink min-w-0',
                        isPromptFilterActive
                            ? 'bg-primary/15 text-primary hover:bg-primary/20'
                            : 'bg-muted text-muted-foreground hover:bg-accent hover:text-foreground',
                    )}
                    aria-label={`Filter to prompt: ${promptTitle}`}
                    title={promptTitle}
                >
                    <MessageSquare className="h-2.5 w-2.5 flex-shrink-0" />
                    <span className="truncate">{promptTitle}</span>
                </button>
            )}
            {hasValidCreatedAt && (
                <span
                    className="text-xs text-muted-foreground shrink-0"
                    // ISO format avoids server/client locale + timezone
                    // mismatches that `toLocaleString()` would surface as
                    // React hydration warnings on the `title` attribute.
                    title={createdAtDate.toISOString()}
                >
                    · {formatDistanceToNow(createdAtDate, { addSuffix: false })}
                </span>
            )}
            {isArchived && (
                <Badge variant="secondary" className="text-xs flex-shrink-0">Archived</Badge>
            )}
            {reply.record.aiStatus === 'skipped_too_short' && (
                <Badge variant="secondary" className="text-xs flex-shrink-0" title="Audio is too short to transcribe">
                    Too short
                </Badge>
            )}
        </>
    );

    // Meta line inherits the primitive's `text-xs text-muted-foreground` —
    // no font-size override, matching the People and Performance meta lines.
    const metaLine = reply.transcription ? (
        <div className="flex items-center justify-between gap-3">
            <p className="line-clamp-1 flex-1 min-w-0 select-text">
                {highlightText ? (
                    <HighlightedText text={reply.transcription} highlight={highlightText} />
                ) : (
                    reply.transcription
                )}
            </p>
            {typeof reply.duration === 'number' && (
                <span
                    className="shrink-0 tabular-nums"
                    title={`${reply.duration.toFixed(1)}s`}
                >
                    {formatDuration(reply.duration, { compact: true })}
                </span>
            )}
        </div>
    ) : undefined;

    const rightSlot = (
        <>
            {reply.engagementScore && (
                // Engagement score uses the muted register — no heat-map color —
                // so the rest of the row stays calm and aligned with the People
                // and Performance panels' chromatic baseline. The high/low
                // signal is still visible via the score number itself.
                <div className="flex items-center gap-1 text-xs text-muted-foreground tabular-nums">
                    <TrendingUp className="h-3 w-3" />
                    {reply.engagementScore}/10
                </div>
            )}
            <button
                type="button"
                onClick={(e) => {
                    e.stopPropagation();
                    onTogglePlay(reply, e);
                }}
                className={cn(
                    "p-1.5 rounded-full cursor-pointer focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none transition-colors",
                    isPlaying
                        ? "bg-primary text-primary-foreground"
                        : "hover:bg-accent text-muted-foreground hover:text-foreground"
                )}
                aria-label={isPlaying ? `Pause reply from ${handle}` : `Play reply from ${handle}`}
                title={isPlaying ? "Pause" : "Play"}
            >
                {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
            </button>
            {onStatusChange && !isMultiSelectMode && (
                <ReplyListItemMenu
                    isArchived={isArchived}
                    onStatusChange={(status) => onStatusChange(reply.record.id, status)}
                    isOpen={menuOpen}
                    onOpenChange={setMenuOpen}
                />
            )}
        </>
    );

    return (
        <div
            className="animate-in fade-in slide-in-from-left-2 duration-300 fill-mode-both"
            style={{
                animationDelay: `${delay}ms`,
                animationFillMode: 'both'
            }}
            onMouseEnter={preloadAudio}
        >
            <DashboardListRow
                isSelected={isSelected}
                onSelect={handleRowSelect}
                // archived rows dim; unread rows get a soft muted background.
                // selection wins over both — handled inside the primitive.
                emphasis={isArchived ? 'subtle' : !reply.isRead ? 'unread' : 'default'}
                leftSlot={leftSlot}
                title={title}
                titleBadges={titleBadges}
                metaLine={metaLine}
                rightSlot={rightSlot}
                className={cn(
                    // When the action menu is open, elevate the row so its
                    // dropdown can paint above sibling rows. The row already
                    // has `position: relative` from the primitive base.
                    menuOpen && 'z-30',
                )}
            />
        </div>
    );
});
