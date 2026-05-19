import { memo, useState, useRef, useEffect, useCallback, Fragment } from 'react';
import type { ReplyView } from 'shared/types';
import { Play, Pause, TrendingUp, MoreVertical, Archive, Trash2, RotateCcw, CheckSquare } from 'lucide-react';
import { formatDistanceToNow } from 'date-fns';
import { cn, formatDuration } from '@/lib/utils';
import { getInitials } from '@/lib/utils/get-initials';
import { Badge } from '@/components/ui/badge';
import { DashboardListRow } from '@/components/layout/DashboardListRow';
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
}: ReplyListItemProps) {
    const handle = reply.author.handle || reply.author.phoneNumber || 'Anonymous';
    const initial = getInitials(handle, 1);
    const isArchived = reply.record.status === 'archived';

    const delay = Math.min(index * TIMING.ANIMATION.STAGGER_STEP, TIMING.ANIMATION.STAGGER_MAX);

    const [menuOpen, setMenuOpen] = useState(false);
    const menuRef = useRef<HTMLDivElement>(null);
    const preloadedRef = useRef(false);

    // Pre-warm the audio proxy cache on hover so playback starts faster
    const preloadAudio = useCallback(() => {
        if (preloadedRef.current || !reply.record.audioUrl) return;
        preloadedRef.current = true;
        const url = getAudioProxyUrl(reply.record.enhancedAudioUrl || reply.record.audioUrl);
        fetch(url, { credentials: 'same-origin', redirect: 'manual' }).catch(() => { });
    }, [reply.record.audioUrl, reply.record.enhancedAudioUrl]);

    // Close menu on outside click
    useEffect(() => {
        if (!menuOpen) return;
        const handler = (e: MouseEvent) => {
            if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
                setMenuOpen(false);
            }
        };
        document.addEventListener('mousedown', handler);
        return () => document.removeEventListener('mousedown', handler);
    }, [menuOpen]);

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
                // `relative` anchors the absolute dropdown; row-level z-30 (set on
                // the row when `menuOpen`) handles stacking against sibling rows.
                <div className="relative" ref={menuRef}>
                    <button
                        type="button"
                        onClick={(e) => {
                            e.stopPropagation();
                            setMenuOpen(!menuOpen);
                        }}
                        className="p-1.5 rounded-full hover:bg-accent text-muted-foreground hover:text-foreground opacity-0 group-hover:opacity-100 transition-opacity focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none cursor-pointer"
                        aria-label="Reply actions"
                    >
                        <MoreVertical className="h-4 w-4" />
                    </button>
                    {menuOpen && (
                        <div className="absolute right-0 top-full mt-1 bg-popover border border-border rounded-md shadow-md z-50 py-1 min-w-[140px]">
                            {isArchived ? (
                                <>
                                    <button
                                        type="button"
                                        className="w-full px-3 py-1.5 text-sm text-left hover:bg-accent flex items-center gap-2 cursor-pointer"
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            setMenuOpen(false);
                                            onStatusChange(reply.record.id, 'live');
                                        }}
                                    >
                                        <RotateCcw className="h-3.5 w-3.5" />
                                        Restore
                                    </button>
                                    <button
                                        type="button"
                                        className="w-full px-3 py-1.5 text-sm text-left hover:bg-accent flex items-center gap-2 text-destructive cursor-pointer"
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            setMenuOpen(false);
                                            onStatusChange(reply.record.id, 'deleted');
                                        }}
                                    >
                                        <Trash2 className="h-3.5 w-3.5" />
                                        Delete
                                    </button>
                                </>
                            ) : (
                                <>
                                    <button
                                        type="button"
                                        className="w-full px-3 py-1.5 text-sm text-left hover:bg-accent flex items-center gap-2 cursor-pointer"
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            setMenuOpen(false);
                                            onStatusChange(reply.record.id, 'archived');
                                        }}
                                    >
                                        <Archive className="h-3.5 w-3.5" />
                                        Archive
                                    </button>
                                    <button
                                        type="button"
                                        className="w-full px-3 py-1.5 text-sm text-left hover:bg-accent flex items-center gap-2 text-destructive cursor-pointer"
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            setMenuOpen(false);
                                            onStatusChange(reply.record.id, 'deleted');
                                        }}
                                    >
                                        <Trash2 className="h-3.5 w-3.5" />
                                        Delete
                                    </button>
                                </>
                            )}
                        </div>
                    )}
                </div>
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
