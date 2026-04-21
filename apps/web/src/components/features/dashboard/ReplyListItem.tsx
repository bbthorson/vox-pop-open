import { memo, useState, useRef, useEffect, useCallback, Fragment } from 'react';
import type { ReplyView } from 'shared/types';
import { Play, Pause, TrendingUp, MoreVertical, Archive, Trash2, RotateCcw, CheckSquare } from 'lucide-react';
import { formatDistanceToNow } from 'date-fns';
import { cn } from '@/lib/utils';
import { getInitials } from '@/lib/utils/get-initials';
import { TIMING } from '@/config/timing';
import { DASHBOARD_CONFIG, getAudioProxyUrl } from '@/config/dashboard';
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

/** Format audio duration (seconds) as a compact chip — "7s" under a minute, "1:23" above. */
function formatDuration(sec: number): string {
    if (!Number.isFinite(sec) || sec < 0) return '';
    const totalSeconds = Math.round(sec);
    if (totalSeconds < 60) return `${totalSeconds}s`;
    const mins = Math.floor(totalSeconds / 60);
    const rem = totalSeconds % 60;
    return `${mins}:${rem.toString().padStart(2, '0')}`;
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
        fetch(url, { credentials: 'same-origin', redirect: 'manual' }).catch(() => {});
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

    return (
        <div
            className="animate-in fade-in slide-in-from-left-2 duration-300 fill-mode-both"
            style={{
                animationDelay: `${delay}ms`,
                animationFillMode: 'both'
            }}
        >
            <div
                className={cn(
                    "relative w-full text-left px-4 py-3 border-b border-border/50 transition-all duration-150 group",
                    isSelected
                        ? "bg-accent border-l-2 border-l-primary"
                        : "hover:bg-accent/50 border-l-2 border-l-transparent",
                    !reply.isRead && !isSelected && "bg-muted/50",
                    isArchived && "opacity-60"
                )}
                onMouseEnter={preloadAudio}
            >
                {/* Primary Action - Covers entire card */}
                <button
                    type="button"
                    onClick={() => {
                        if (isMultiSelectMode && onToggleCheck) {
                            onToggleCheck(reply.record.id);
                        } else {
                            onSelect(reply);
                        }
                    }}
                    className="absolute inset-0 w-full h-full focus:outline-none focus:ring-2 focus:ring-inset focus:ring-ring z-0 cursor-pointer"
                    aria-label={isMultiSelectMode ? `Toggle selection for reply from ${handle}` : `Select reply from ${handle}`}
                />

                {/* Content Layer — z-10 above the full-card button; z-30 when menu open to let dropdown escape */}
                <div className={cn("relative pointer-events-none", menuOpen ? "z-30" : "z-10")}>
                    {/* Row 1: avatar | handle · timestamp | right actions */}
                    <div className="flex items-center justify-between gap-2 mb-1">
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                            {/* Checkbox or Avatar */}
                            {isMultiSelectMode ? (
                                <div className={cn(
                                    "w-8 h-8 shrink-0 rounded flex items-center justify-center border-2 transition-colors pointer-events-auto",
                                    isChecked
                                        ? "bg-primary border-primary text-primary-foreground"
                                        : "border-muted-foreground/40 text-transparent hover:border-primary/60"
                                )}>
                                    <CheckSquare className="h-4 w-4" />
                                </div>
                            ) : (
                                <div className={cn(
                                    "w-8 h-8 shrink-0 rounded-full flex items-center justify-center font-semibold text-xs",
                                    isSelected
                                        ? "bg-primary text-primary-foreground"
                                        : "bg-muted text-muted-foreground"
                                )}>
                                    {initial}
                                </div>
                            )}
                            <div className="flex items-center gap-1.5 min-w-0">
                                {reply.author.handle ? (
                                    <Link
                                        href={`/dashboard?tab=people&person=${encodeURIComponent(reply.author.handle)}`}
                                        className={cn(
                                            "text-sm hover:underline pointer-events-auto truncate",
                                            !reply.isRead ? "font-semibold text-foreground" : "font-medium text-foreground/90"
                                        )}
                                        onClick={(e) => e.stopPropagation()}
                                    >
                                        {handle}
                                    </Link>
                                ) : (
                                    <h4 className={cn(
                                        "text-sm truncate",
                                        !reply.isRead ? "font-semibold text-foreground" : "font-medium text-foreground/90"
                                    )}>
                                        {handle}
                                    </h4>
                                )}
                                {!reply.isRead && (
                                    <span className="w-2 h-2 rounded-full bg-primary flex-shrink-0" title="New" />
                                )}
                                {isArchived && (
                                    <span className="text-[10px] uppercase tracking-wide text-muted-foreground bg-muted px-1.5 py-0.5 rounded shrink-0">
                                        Archived
                                    </span>
                                )}
                                {reply.record.aiStatus === 'skipped_too_short' && (
                                    <span
                                        className="text-[10px] uppercase tracking-wide text-muted-foreground bg-muted px-1.5 py-0.5 rounded shrink-0"
                                        title="Audio is too short to transcribe"
                                    >
                                        Too short
                                    </span>
                                )}
                                {/* Timestamp — inline on row 1, collapses the old two-row header */}
                                <span className="text-xs text-muted-foreground shrink-0 ml-0.5" title={new Date(reply.record.createdAt).toLocaleString()}>
                                    · {formatDistanceToNow(reply.record.createdAt, { addSuffix: false })}
                                </span>
                            </div>
                        </div>
                        <div className="flex items-center gap-1 pointer-events-auto">
                            {reply.engagementScore && (
                                <div className={cn(
                                    "flex items-center gap-1 text-xs",
                                    reply.engagementScore >= DASHBOARD_CONFIG.ENGAGEMENT_SCORE.HIGH_THRESHOLD
                                        ? "text-emerald-600 dark:text-emerald-400"
                                        : reply.engagementScore <= DASHBOARD_CONFIG.ENGAGEMENT_SCORE.LOW_THRESHOLD
                                            ? "text-orange-600 dark:text-orange-400"
                                            : "text-muted-foreground"
                                )}>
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
                            {/* Action Menu */}
                            {onStatusChange && !isMultiSelectMode && (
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
                        </div>
                    </div>
                    {reply.transcription && (
                        <div className="flex items-center justify-between gap-3 ml-10 pointer-events-auto">
                            <p className="text-sm text-muted-foreground line-clamp-1 flex-1 min-w-0 select-text">
                                {highlightText ? (
                                    <HighlightedText text={reply.transcription} highlight={highlightText} />
                                ) : (
                                    reply.transcription
                                )}
                            </p>
                            {typeof reply.duration === 'number' && (
                                <span
                                    className="text-xs text-muted-foreground shrink-0 tabular-nums"
                                    title={`${reply.duration.toFixed(1)}s`}
                                >
                                    {formatDuration(reply.duration)}
                                </span>
                            )}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
});
