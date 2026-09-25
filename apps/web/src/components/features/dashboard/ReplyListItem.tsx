import { memo, useRef, useCallback, useEffect, Fragment } from 'react';
import { useReducedMotion } from 'framer-motion';
import type { ReplyView } from 'shared/types/views';
import { MessageSquare, Play, Pause, CheckSquare } from 'lucide-react';
import { formatDistanceToNow } from 'date-fns';
import { HairlineRipple } from '@vox-pop/brand-ui';
import { cn, formatDuration } from '@vox-pop/ui/lib/utils';
import { DashboardListRow } from '@/components/layout/DashboardListRow';
import { ReplyListItemMenu } from './ReplyListItemMenu';
import { TIMING } from '@/config/timing';
import Link from 'next/link';
import { preferredAudioUrl } from '@/lib/reply-audio';
import { phoneCallerLabel } from 'shared/utils/phone-mask';

/**
 * One shared media element for cache-warming, across every row in the list.
 *
 * A per-row element would leave one live `HTMLMediaElement` (and decoder) per
 * row the pointer ever grazed — browsers cap those. Reassigning `src` on a
 * single element aborts the previous warm-up and starts the new one, which is
 * the behavior we want anyway: the row the pointer is on now is the row about
 * to be clicked. Bytes already pulled for an aborted row stay in the HTTP
 * cache regardless.
 *
 * Created lazily inside the callback (never at module scope) — `Audio` doesn't
 * exist during SSR.
 */
let preloadAudioEl: HTMLAudioElement | null = null;

interface ReplyListItemProps {
    reply: ReplyView;
    index: number;
    isSelected: boolean;
    isPlaying: boolean;
    onSelect: (reply: ReplyView) => void;
    onTogglePlay: (reply: ReplyView, e?: React.MouseEvent) => void;
    onStatusChange?: (replyId: string, status: 'live' | 'archived') => void;
    /** Undo for the automatic mark-on-select. Omitted ⇒ the menu item hides. */
    onMarkUnread?: (replyId: string) => void;
    isMultiSelectMode?: boolean;
    isChecked?: boolean;
    onToggleCheck?: (id: string) => void;
    highlightText?: string;
    /**
     * Optional prompt-title pill. When provided alongside `onFilterByPrompt`,
     * renders as the row's `extraRow` (the same slot Prompts uses for
     * its sentiment bar). `ReplyFeedPanel` gates this on `allPrompts.length
     * > 1` so single-prompt accounts get a cleaner row.
     */
    promptTitle?: string;
    /** True when the feed is currently scoped to this row's prompt. */
    isPromptFilterActive?: boolean;
    /** Click handler for the prompt pill (toggles feed scope to/from this prompt). */
    onFilterByPrompt?: () => void;
}

function HighlightedText({ text, highlight }: { text: string; highlight: string }) {
    if (!highlight || highlight.length < 2) return <>{text}</>;

    const regex = new RegExp(`(${highlight.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
    // `String.split` with a capturing group interleaves the captures into the
    // result, so matches are exactly the odd indices:
    //   'a foo b foo'.split(/(foo)/i) → ['a ', 'foo', ' b ', 'foo', '']
    //
    // This previously re-ran `regex.test(part)` on each part to decide. That
    // was correct but only by a non-obvious accident: `.test()` on a /g regex
    // carries `lastIndex` between calls, and it happened to work here solely
    // because a failed test resets `lastIndex` to 0 and the separator parts can
    // never contain the search term. Indexing doesn't depend on that reasoning,
    // and skips a regex execution per part.
    const parts = text.split(regex);

    return (
        <>
            {parts.map((part, i) =>
                i % 2 === 1 ? (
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
    onMarkUnread,
    isMultiSelectMode,
    isChecked,
    onToggleCheck,
    highlightText,
    promptTitle,
    isPromptFilterActive = false,
    onFilterByPrompt,
}: ReplyListItemProps) {
    // A phone replier goes by `Caller ···4821`, never the full number — the
    // owner can reveal it from the person's detail panel.
    const handle = reply.author.handle || phoneCallerLabel(reply.author.phoneNumber) || 'Anonymous';
    const isArchived = reply.record.status === 'archived';
    const reducedMotion = useReducedMotion() ?? false;

    const delay = Math.min(index * TIMING.ANIMATION.STAGGER_STEP, TIMING.ANIMATION.STAGGER_MAX);

    const preloadedRef = useRef(false);

    // Pre-warm the audio cache on hover (desktop) or first touch (mobile) so
    // playback starts faster. Idempotent via `preloadedRef`.
    //
    // Warmed with a media element, not a `fetch`: the URL is a signed Storage
    // URL on another origin, and a cross-origin `fetch` without CORS just
    // errors out. (It used to warm core-api's same-origin audio proxy — gone
    // with core-api in F7 B.) A media load needs no CORS and fills the same
    // HTTP cache the `<audio>` element will read from. See `preloadAudioEl`
    // for why the element is shared rather than per-row.
    const preloadAudio = useCallback(() => {
        // `preferredAudioUrl` is shared with the panel's player — warming a
        // different URL than playback requests makes the whole mechanism a
        // no-op, which is what happened for every reply with enhanced audio.
        const url = preferredAudioUrl(reply);
        if (preloadedRef.current || !url) return;
        preloadedRef.current = true;
        if (!preloadAudioEl) {
            preloadAudioEl = new Audio();
            preloadAudioEl.preload = 'auto';
        }
        preloadAudioEl.src = url;
    }, [reply]);

    // On touch, `pointerdown` also fires at the start of a scroll fling — so we
    // can't preload eagerly there or flicking the list would fetch audio for
    // every row the finger grazes. Defer the touch preload briefly and cancel
    // it if the finger moves/lifts, so it only commits on a deliberate tap.
    // Mouse/pen are deliberate, so they preload immediately.
    const preloadTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const cancelPreload = useCallback(() => {
        if (preloadTimeoutRef.current) {
            clearTimeout(preloadTimeoutRef.current);
            preloadTimeoutRef.current = null;
        }
    }, []);
    const handlePreloadPointerDown = useCallback((e: React.PointerEvent) => {
        if (e.pointerType === 'touch') {
            cancelPreload();
            preloadTimeoutRef.current = setTimeout(preloadAudio, 150);
        } else {
            preloadAudio();
        }
    }, [cancelPreload, preloadAudio]);
    useEffect(() => cancelPreload, [cancelPreload]);

    const handleRowSelect = () => {
        if (isMultiSelectMode && onToggleCheck) {
            onToggleCheck(reply.record.id);
        } else {
            onSelect(reply);
        }
    };

    // leftSlot is reserved exclusively for the multi-select checkbox — a
    // transient mode, not part of the steady-state layout. In normal browsing
    // the row has no left column, so the title column aligns with the People
    // and Prompts tabs (which also dropped their left slots — see
    // `specs/design-system.md` "dashboard list row" section).
    const leftSlot = isMultiSelectMode ? (
        <div className={cn(
            'h-9 w-9 rounded flex items-center justify-center border-2 transition-colors',
            isChecked
                ? 'bg-primary border-primary text-primary-foreground'
                : 'border-muted-foreground/40 text-transparent hover:border-primary/60',
        )}>
            <CheckSquare className="h-4 w-4" />
        </div>
    ) : undefined;

    // Coerce createdAt to a Date and guard against invalid values.
    // TimestampSchema's `z.string()` branch transforms via `new Date(str)`,
    // which produces an Invalid Date for malformed strings. date-fns'
    // `formatDistanceToNow(invalid)` throws RangeError — that was the most
    // likely SSR crash culprit on the Replies tab (rendered eagerly only when
    // the feed cache is seeded, i.e. on direct /dashboard or ?tab=inbox loads).
    const createdAtDate = reply.record.createdAt instanceof Date
        ? reply.record.createdAt
        : new Date(reply.record.createdAt as string | number);
    // Truthiness check catches null/undefined/empty-string — `new Date(null)`
    // returns the epoch (Jan 1 1970) with a non-NaN getTime(), so the NaN
    // guard alone would let missing timestamps through as "55 years ago".
    const hasValidCreatedAt = !!reply.record.createdAt && !Number.isNaN(createdAtDate.getTime());

    // Title row = the content of the reply (the transcript). Mirrors
    // People/Prompts where the title is the row's primary noun. When
    // the transcript is unavailable we fall back to an italic placeholder
    // keyed off `aiStatus` so the row still says something useful instead
    // of going blank.
    const transcriptionPlaceholder = (() => {
        switch (reply.aiStatus) {
            case 'skipped_too_short':
                return 'Audio too short to transcribe';
            case 'error':
                return 'Transcription unavailable';
            case 'complete':
                return 'No transcription';
            // Transcription itself is free (it runs on Antiphony), so a gated
            // reply usually HAS a transcript and never reaches this fallback.
            // When it doesn't, "pending…" would be a lie — nothing is coming
            // for this account. The Insights upsell in ReplyDetailPanel is
            // where the reason gets explained; the row just stays honest.
            case 'gated':
                return 'No transcription';
            case 'pending':
            default:
                return 'Transcription pending…';
        }
    })();
    const title = reply.transcription ? (
        <span className={cn(!reply.isRead && 'font-semibold')}>
            {highlightText ? (
                <HighlightedText text={reply.transcription} highlight={highlightText} />
            ) : (
                reply.transcription
            )}
        </span>
    ) : (
        <span className="italic text-muted-foreground">{transcriptionPlaceholder}</span>
    );

    // No title-row badges in the steady state — unread is signalled by the bold
    // title (below), and the Archived signal lives in `emphasis="subtle"`.
    // Keeping the title row pure makes the transcript scan cleanly.
    const titleBadges = undefined;

    // metaLine = pure metadata about this row (matches People + Prompts).
    // Replaces the old "title row of badges". Speaker is a Link into the
    // Relationships tab so identity is still navigable.
    const speakerNode = reply.author.handle ? (
        <Link
            href={`/?tab=relationships&person=${encodeURIComponent(reply.author.handle)}`}
            className="hover:underline text-foreground/90"
            onClick={(e) => e.stopPropagation()}
        >
            {handle}
        </Link>
    ) : (
        <span>{handle}</span>
    );
    const metaLine = (
        <span className="flex items-center gap-3 min-w-0">
            <span className="truncate min-w-0">{speakerNode}</span>
            {hasValidCreatedAt && (
                <>
                    <span aria-hidden="true">·</span>
                    <span
                        className="shrink-0"
                        title={createdAtDate.toISOString()}
                        // `formatDistanceToNow` is wall-clock-dependent —
                        // server and client can produce "1 minute" vs "2
                        // minutes" if they hydrate on opposite sides of a
                        // minute boundary. Standard React handling for
                        // timestamp drift.
                        suppressHydrationWarning
                    >
                        {formatDistanceToNow(createdAtDate, { addSuffix: false })}
                    </span>
                </>
            )}
            {typeof reply.duration === 'number' && (
                <>
                    <span aria-hidden="true">·</span>
                    <span
                        className="shrink-0 tabular-nums"
                        title={`${reply.duration.toFixed(1)}s`}
                    >
                        {formatDuration(reply.duration, { compact: true })}
                    </span>
                </>
            )}
            {reply.engagementScore != null && (
                <>
                    <span aria-hidden="true">·</span>
                    <span
                        className="shrink-0 tabular-nums"
                        title="Engagement score (1-10)"
                    >
                        {reply.engagementScore}/10
                    </span>
                </>
            )}
        </span>
    );

    // extraRow holds the prompt-pill — visual-widget tier (same slot as
    // the Prompts tab's sentiment bar). Only renders when the parent passes
    // `promptTitle` + `onFilterByPrompt`, which `ReplyFeedPanel` gates on
    // `allPrompts.length > 1` — single-prompt accounts get a cleaner row.
    const extraRow = promptTitle && onFilterByPrompt ? (
        <button
            type="button"
            onClick={(e) => {
                e.stopPropagation();
                onFilterByPrompt();
            }}
            className={cn(
                'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium transition-colors cursor-pointer max-w-full',
                isPromptFilterActive
                    ? 'bg-primary/15 text-primary hover:bg-primary/20'
                    : 'bg-muted text-muted-foreground hover:bg-primary/10 hover:text-foreground',
            )}
            aria-label={`Filter to prompt: ${promptTitle}`}
            title={promptTitle}
        >
            <MessageSquare className="h-2.5 w-2.5 flex-shrink-0" />
            <span className="truncate">{promptTitle}</span>
        </button>
    ) : undefined;

    const rightSlot = (
        <>
            {/* "Now playing" hairline — the same brand mark the dots use, shrunk
                to a micro-ripple behind the active row's button. Only the playing
                row mounts it (playback is single-instance), so at most one canvas
                animates at a time. */}
            <span className="relative inline-flex items-center justify-center">
                {isPlaying && (
                    <HairlineRipple
                        dotSize={28}
                        reach={8}
                        active
                        reducedMotion={reducedMotion}
                    />
                )}
                <button
                    type="button"
                    onClick={(e) => {
                        e.stopPropagation();
                        onTogglePlay(reply, e);
                    }}
                    className={cn(
                        'relative z-10 p-1.5 rounded-full cursor-pointer focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none transition-colors',
                        isPlaying
                            ? 'bg-primary text-primary-foreground'
                            : 'hover:bg-primary/10 text-muted-foreground hover:text-foreground',
                    )}
                    aria-label={isPlaying ? `Pause reply from ${handle}` : `Play reply from ${handle}`}
                    title={isPlaying ? 'Pause' : 'Play'}
                >
                    {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                </button>
            </span>
            {onStatusChange && !isMultiSelectMode && (
                <ReplyListItemMenu
                    isArchived={isArchived}
                    isRead={reply.isRead}
                    onStatusChange={(status) => onStatusChange(reply.record.id, status)}
                    onMarkUnread={
                        onMarkUnread ? () => onMarkUnread(reply.record.id) : undefined
                    }
                />
            )}
        </>
    );

    return (
        <div
            // The entrance animation is plain CSS (`animate-in`), not
            // framer-motion, so `useReducedMotion()` does not suppress it the
            // way it does `HairlineRipple` below — the class has to be dropped
            // by hand. Both halves matter: without the class the row appears at
            // full opacity, and without clearing `animationDelay` a row that no
            // longer animates would still be held invisible by `fill-mode:both`
            // for up to STAGGER_MAX ms.
            className={cn(
                !reducedMotion &&
                    'animate-in fade-in slide-in-from-left-2 duration-300 fill-mode-both',
            )}
            style={
                reducedMotion
                    ? undefined
                    : {
                          animationDelay: `${delay}ms`,
                          animationFillMode: 'both',
                      }
            }
            onMouseEnter={preloadAudio}
            onPointerDown={handlePreloadPointerDown}
            onPointerMove={cancelPreload}
            onPointerUp={cancelPreload}
            onPointerCancel={cancelPreload}
        >
            <DashboardListRow
                isSelected={isSelected}
                onSelect={handleRowSelect}
                // archived rows dim; selection wins, handled inside the primitive.
                // Unread is signalled by the bold title (above), not a row-level
                // background tint — that tint made the reply rows read as a
                // different surface from every other tab's list.
                emphasis={isArchived ? 'subtle' : 'default'}
                leftSlot={leftSlot}
                title={title}
                titleBadges={titleBadges}
                metaLine={metaLine}
                extraRow={extraRow}
                rightSlot={rightSlot}
            />
        </div>
    );
});
