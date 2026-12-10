import { clampLines, wrapLines, type MeasureText } from './timeline';
import { shareVideoFormat, type ShareVideoFormat, type ShareVideoFormatId } from './format';

/**
 * Where everything sits in a share-video frame, per format.
 *
 * Pure and DOM-free like `timeline.ts`: text is measured by the caller (canvas
 * `measureText`, once per render) and passed in, and everything here is plain
 * arithmetic, so the guarantees the frame makes are unit-tested rather than
 * eyeballed — chiefly that the ripple rings can never reach the title above
 * them or the captions below them, whatever the title's length.
 *
 * The frame is a vertical stack, top to bottom:
 *
 *   header   `@handle asks` left, the Vox Pop lockup (app tile + wordmark) right
 *   title    the question in Arvo, sized to fill its slot (1–3 lines, 4 portrait)
 *   stage    the listen dot and its ripples, centred in whatever height is left
 *   foot     burned-in captions — or, with no transcript, the waveform — and on
 *            the end card "Reply with your voice", the prompt link and the
 *            lockup again as the sign-off
 *
 * The stage takes the slack: a one-line title gives the dot a taller stage and
 * a bigger dot, so a short question never leaves an empty band under it.
 * Coordinates are canvas pixels; both formats are 720 wide.
 */

export interface FormatMetrics {
    width: number;
    height: number;
    /** Left/right inset for all text. */
    side: number;
    /** Top of the header text, below any platform chrome. */
    top: number;
    /** Bottom of the foot, above any platform chrome. */
    bottom: number;
    handleSize: number;
    /**
     * The lockup's wordmark size (Arvo bold). The app tile beside it is
     * `MARK_TILE` × this, so the two scale together.
     */
    markSize: number;
    /** Space between the end card's link and the lockup under it. */
    endMarkGap: number;
    /** Gap from the header baseline to the top of the title. */
    headerGap: number;
    /** Title sizes to try, largest first; the largest that fits wins. */
    titleSizes: readonly number[];
    titleMaxLines: number;
    /** The title's slot height, so a long title shrinks rather than starving the stage. */
    titleMaxHeight: number;
    titleLeading: number;
    captionSize: number;
    captionLeading: number;
    captionMaxLines: number;
    captionWidth: number;
    /** Space between the stage and the text above / below it. */
    stageGap: number;
    dotMinR: number;
    dotMaxR: number;
    endHeadingSize: number;
    endLinkSize: number;
    /** The link shrinks to fit down to this, then ellipsizes. */
    endLinkMinSize: number;
    /**
     * Lines the link may take before it shrinks. Portrait has the foot height
     * for two, so a long link breaks after a `/` at full size instead.
     */
    endLinkMaxLines: number;
    /** Bars in the no-transcript waveform strip. */
    waveformBars: number;
}

/**
 * Per-format constants.
 *
 * Captions: the video autoplays muted, so the captions are the primary
 * channel. 40 px semibold on a 720 frame is ~20 css px in a 360 px-wide phone
 * feed — body-text size, read at a glance — where the old 33 px regular was
 * ~16 px and thin. Portrait frames show full-screen, so 46 px there.
 *
 * Portrait insets: Reels / TikTok / Shorts lay their own UI over the frame —
 * tabs at the top, caption and buttons along the bottom, an action column at
 * the right edge. `top`/`bottom` keep text out of those bands (about 10% and
 * 17% of the height) and the wider `side` keeps caption line ends clear of the
 * action column. Square feed posts get no overlay, so square uses the frame.
 */
const METRICS: Record<ShareVideoFormatId, Omit<FormatMetrics, 'width' | 'height'>> = {
    square: {
        side: 48,
        top: 40,
        bottom: 684,
        handleSize: 24,
        markSize: 24,
        endMarkGap: 14,
        headerGap: 26,
        titleSizes: [56, 50, 46, 42, 38, 34],
        titleMaxLines: 3,
        titleMaxHeight: 150,
        titleLeading: 1.16,
        captionSize: 40,
        captionLeading: 1.25,
        captionMaxLines: 2,
        captionWidth: 624,
        stageGap: 18,
        dotMinR: 64,
        dotMaxR: 116,
        endHeadingSize: 40,
        endLinkSize: 28,
        endLinkMinSize: 20,
        endLinkMaxLines: 1,
        waveformBars: 40,
    },
    portrait: {
        side: 72,
        top: 132,
        bottom: 1066,
        handleSize: 28,
        markSize: 28,
        endMarkGap: 30,
        headerGap: 34,
        titleSizes: [68, 62, 56, 52, 48, 44],
        titleMaxLines: 4,
        titleMaxHeight: 270,
        titleLeading: 1.14,
        captionSize: 46,
        captionLeading: 1.25,
        captionMaxLines: 3,
        captionWidth: 560,
        stageGap: 32,
        dotMinR: 80,
        dotMaxR: 150,
        endHeadingSize: 46,
        endLinkSize: 30,
        endLinkMinSize: 22,
        endLinkMaxLines: 2,
        waveformBars: 36,
    },
};

export function formatMetrics(format: ShareVideoFormat | ShareVideoFormatId): FormatMetrics {
    const f = typeof format === 'string' ? shareVideoFormat(format) : format;
    return { ...METRICS[f.id], width: f.width, height: f.height };
}

// ---------------------------------------------------------------------------
// Text fitting
// ---------------------------------------------------------------------------

interface TitleFit {
    lines: string[];
    size: number;
}

/**
 * The largest title size whose wrap fits the slot: at most `maxLines` lines,
 * no line wider than the column, and no taller than `titleMaxHeight`. A short
 * question is set big — it is the hook, and the first frame is the thumbnail —
 * and a long one steps down before it is ever cut. Only past the smallest size
 * is it clamped with an ellipsis.
 *
 * `measureAt(size)` measures in the heading face at that size.
 */
export function fitTitle(
    text: string,
    m: FormatMetrics,
    measureAt: (size: number) => MeasureText,
): TitleFit {
    const width = m.width - 2 * m.side;
    const clean = text.trim() || 'Voice prompt';
    for (const size of m.titleSizes) {
        const measure = measureAt(size);
        const lines = wrapLines(clean, width, measure);
        const tall = titleBlockHeight(lines.length, size, m.titleLeading);
        if (
            lines.length <= m.titleMaxLines &&
            tall <= m.titleMaxHeight &&
            lines.every((l) => measure(l) <= width)
        ) {
            return { lines: balancedWrap(clean, width, measure), size };
        }
    }
    const size = m.titleSizes[m.titleSizes.length - 1];
    const measure = measureAt(size);
    const lines = clampLines(clean, width, m.titleMaxLines, measure).map((l) =>
        fitSingleLine(l, width, measure),
    );
    return { lines, size };
}

/**
 * Wrap into as few lines as greedy wrapping at `maxWidth` needs, but with the
 * lines as even as possible: the narrowest column that still takes that many
 * lines. "Best advice you / ever got?" rather than "Best advice you ever /
 * got?" — no orphan word on the last line of a title or a caption cue. Never
 * adds a line, so a cue that `chunkCaptions` fitted still fits.
 */
export function balancedWrap(text: string, maxWidth: number, measure: MeasureText): string[] {
    const greedy = wrapLines(text, maxWidth, measure);
    if (greedy.length <= 1) return greedy;
    let lo = maxWidth / greedy.length;
    let hi = maxWidth;
    // ~1 px precision; each step is one greedy wrap of a short string.
    while (hi - lo > 1) {
        const mid = (lo + hi) / 2;
        const lines = wrapLines(text, mid, measure);
        const fits = lines.length <= greedy.length && lines.every((l) => measure(l) <= mid);
        if (fits) hi = mid;
        else lo = mid;
    }
    return wrapLines(text, hi, measure);
}

/**
 * The end card's link, as lines: whole when it fits at full size; otherwise,
 * when `maxLines` allows, broken after the last `/` that leaves both halves
 * fitting (`voxpop.audio/@handle/` + `id`) — a URL is read in path segments,
 * so that is where a break reads naturally. `null` when neither works, and the
 * caller shrinks the single line instead.
 */
export function splitLink(
    link: string,
    maxWidth: number,
    maxLines: number,
    measure: MeasureText,
): string[] | null {
    if (measure(link) <= maxWidth) return [link];
    if (maxLines < 2) return null;
    for (let i = link.lastIndexOf('/'); i > 0; i = link.lastIndexOf('/', i - 1)) {
        const head = link.slice(0, i + 1);
        const tail = link.slice(i + 1);
        if (tail && measure(head) <= maxWidth && measure(tail) <= maxWidth) return [head, tail];
    }
    return null;
}

/** Height a title block occupies: line boxes plus the last line's descenders. */
function titleBlockHeight(lines: number, size: number, leading: number): number {
    return Math.max(0, lines - 1) * size * leading + size * 1.12;
}

/**
 * Cut one line to `maxWidth`, ending in an ellipsis when it had to be cut —
 * a long handle or link loses its tail visibly, never overflows the frame.
 */
export function fitSingleLine(text: string, maxWidth: number, measure: MeasureText): string {
    if (measure(text) <= maxWidth) return text;
    let s = text;
    while (s.length > 1 && measure(`${s}…`) > maxWidth) s = s.slice(0, -1);
    return `${s.replace(/[\s.,/]+$/, '')}…`;
}

/**
 * The largest size from `max` down to `min` (in whole px) at which `text`
 * fits `maxWidth` on one line; `min` when none does (the caller ellipsizes).
 */
export function fitSize(
    text: string,
    maxWidth: number,
    max: number,
    min: number,
    measureAt: (size: number) => MeasureText,
): number {
    for (let size = max; size > min; size--) {
        if (measureAt(size)(text) <= maxWidth) return size;
    }
    return min;
}

// ---------------------------------------------------------------------------
// Frame layout
// ---------------------------------------------------------------------------

export interface Rect {
    top: number;
    bottom: number;
}

export interface FrameLayout {
    width: number;
    height: number;
    side: number;
    headerBaseline: number;
    /** Baseline of each title line. */
    titleBaselines: number[];
    titleSize: number;
    /** Lowest pixel the title can ink (descenders included). */
    titleBottom: number;
    /** The band the dot and every ripple stay inside. */
    stage: Rect;
    dot: { cx: number; cy: number; r: number; ringMax: number };
    /** Captions / waveform / end-card text. */
    foot: Rect;
    captionBaselines: number[];
    captionSize: number;
    /** The end card: the listen dot moves to `listenCx`, the reply dot appears at `replyCx`. */
    end: {
        r: number;
        listenCx: number;
        replyCx: number;
        headingBaseline: number;
        /** Baseline of the link's first line; `linkLine` apart after that. */
        linkBaseline: number;
        linkLine: number;
        /** Top of the sign-off lockup's tile, centred under the link. */
        markTop: number;
    };
    progress: { y: number; h: number };
}

/**
 * The app tile's side as a multiple of the wordmark size: the header bar's
 * 32 px mark beside its 18 px wordmark is 1.8, but in a video frame the
 * wordmark carries the name and the tile only has to read as the icon, so
 * it sits a little tighter.
 */
export const MARK_TILE = 1.3;

/** The dot's own pulse (heartbeat + amplitude) peaks at this multiple of its radius. */
export const DOT_MAX_SWELL = 1.12;

/**
 * Lay the frame out for a measured title. `hasCaptions` sizes the foot: a
 * caption box for the transcript, or — with no transcript — just enough for
 * the waveform strip and the end card's two lines, so the stage (and the
 * dot) grows into the space captions would have taken instead of leaving it
 * empty.
 */
export function computeFrameLayout(
    m: FormatMetrics,
    title: TitleFit,
    hasCaptions: boolean,
    linkLines: number = 1,
): FrameLayout {
    const { width, height, side } = m;
    const headerBaseline = m.top + m.handleSize;

    const titleTop = headerBaseline + m.headerGap;
    const titleLine = title.size * m.titleLeading;
    // Arvo's cap height sits ~0.9 em under the line top at these leadings.
    const titleBaselines = title.lines.map((_, i) => titleTop + title.size * 0.9 + i * titleLine);
    const titleBottom = titleTop + titleBlockHeight(title.lines.length, title.size, m.titleLeading);

    const captionLine = m.captionSize * m.captionLeading;
    const linkLine = m.endLinkSize * 1.2;
    const markTile = m.markSize * MARK_TILE;
    const endBlock =
        m.endHeadingSize * 1.25 +
        m.endLinkSize * 1.45 +
        (Math.max(1, linkLines) - 1) * linkLine +
        m.endMarkGap +
        markTile;
    const footHeight = hasCaptions
        ? Math.max(m.captionMaxLines * captionLine, endBlock)
        : Math.max(endBlock, m.captionSize * 2.2);
    const foot = { top: m.bottom - footHeight, bottom: m.bottom };
    const captionBaselines = Array.from(
        { length: m.captionMaxLines },
        (_, i) => foot.top + m.captionSize * 0.92 + i * captionLine,
    );

    const stage = { top: titleBottom + m.stageGap, bottom: foot.top - m.stageGap };
    const half = Math.max(0, (stage.bottom - stage.top) / 2);
    const cy = stage.top + half;
    // The ripples get the outer half of the stage: enough travel that the
    // rings spread out and read as sound at feed size, rather than bunching
    // into a halo, while the dot stays the largest solid thing in the frame.
    const r = Math.max(m.dotMinR, Math.min(m.dotMaxR, half * 0.5));
    const dot = { cx: width / 2, cy, r: Math.min(r, half / DOT_MAX_SWELL), ringMax: half };

    // End card: two dots and a connector, as the OG card's dot pair. The pair
    // fills the column — larger than the listen dot was, now the ripples are
    // gone — so the closing frame is as bold as the OG card it echoes; capped
    // by the stage height so it never reaches the title or the text below.
    const connector = Math.round(width * 0.08);
    const gap = Math.round(width * 0.03);
    const endR = Math.min((width - 2 * side - connector - 2 * gap) / 4, half / DOT_MAX_SWELL);
    const offset = endR + gap + connector / 2;
    const endTop = foot.top + (footHeight - endBlock) / 2;
    const headingBaseline = endTop + m.endHeadingSize * 0.95;
    const linkBaseline = headingBaseline + m.endHeadingSize * 0.3 + m.endLinkSize * 1.15;
    const markTop =
        linkBaseline + (Math.max(1, linkLines) - 1) * linkLine + m.endLinkSize * 0.3 + m.endMarkGap;

    return {
        width,
        height,
        side,
        headerBaseline,
        titleBaselines,
        titleSize: title.size,
        titleBottom,
        stage,
        dot,
        foot,
        captionBaselines,
        captionSize: m.captionSize,
        end: {
            r: endR,
            listenCx: width / 2 - offset,
            replyCx: width / 2 + offset,
            headingBaseline,
            linkBaseline,
            linkLine,
            markTop,
        },
        progress: { y: height - 5, h: 5 },
    };
}
