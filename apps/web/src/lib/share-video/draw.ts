import { editorialTokens } from '@vox-pop/design-tokens/tokens';
import type { TranscriptSegment } from 'shared/types/audio';
import { shareVideoFormat, type ShareVideoFormatId } from './format';
import {
    DOT_MAX_SWELL,
    MARK_TILE,
    balancedWrap,
    computeFrameLayout,
    fitSingleLine,
    fitSize,
    fitTitle,
    formatMetrics,
    splitLink,
    type FormatMetrics,
    type FrameLayout,
} from './layout';
import {
    captionForFrame,
    chunkCaptions,
    clampLines,
    heartbeat,
    outroState,
} from './timeline';

/**
 * Draws one frame of the prompt share video.
 *
 * The composition (`layout.ts` has the geometry and why):
 *
 *   - header: `@handle asks`, and the Vox Pop lockup — the app tile and the
 *     Arvo wordmark, as the site header draws them — on the right, until the
 *     end card's sign-off lockup takes over from it (one logo at a time)
 *   - the question in Arvo, set as large as its length allows: the hook, and
 *     what the first frame (the feed's poster) leads with
 *   - one solid brand-red listen dot holding the avatar (or, with none, a
 *     white audio-lines glyph: someone is speaking), pulsing with a
 *     lub-dub heartbeat plus the audio, ripples confined to the band between
 *     the title and the captions so no ring ever crosses text
 *   - burned-in captions, large and semibold — the muted feed's main channel;
 *     with no transcript, a waveform strip in their place
 *   - the end card (spec § 4): the listen dot steps aside, and the second dot
 *     arrives, empty and waiting, with a mic in it — the reply dot is the
 *     invitation — over "Reply with your voice", the prompt link and the
 *     lockup as the sign-off. This is
 *     the OG prompt card's vocabulary (filled dot → question → empty ring with
 *     a mic), so the video and the card read as one piece of artwork.
 *
 * Frame 0 is complete — no fade from black — because networks use it as the
 * thumbnail. All motion is slow and eased; nothing flashes.
 *
 * Text is measured once per render (`prepare`, cached against the meta
 * object), not per frame: the frame function runs ~2,800 times for 90 s.
 */

/**
 * Canvas can't read CSS variables, so the colors come from the token export
 * (`specs/design-system.md` § "Canvas and CSS Variables"). The video is drawn
 * in the editorial register — warm paper and warm ink, the palette of the
 * public prompt page its link opens — and so is the OG prompt card, so the
 * unfurl, the video and the page read as one surface. Alpha variants are the
 * same tokens with an alpha channel, never new colors.
 */
const E = editorialTokens;
const SHARE_VIDEO_COLORS = {
    ground: `hsl(${E.background})`,
    ink: `hsl(${E.foreground})`,
    muted: `hsl(${E.mutedForeground})`,
    brand: `hsl(${E.primary})`,
    onBrand: `hsl(${E.primaryForeground})`,
    /** The end card's connector between the two dots. */
    rule: `hsl(${E.rule})`,
    /** The unplayed part of the waveform strip. */
    track: `hsl(${E.mutedForeground} / 0.3)`,
} as const;

/**
 * The product name as the wordmark sets it. A literal rather than
 * `APP_CONFIG.NAME`: that module reads `process.env`, which the frame harness's
 * browser bundle has none of, and the name is not configuration.
 */
const WORDMARK = 'Vox Pop';

/** Resolved font-family lists; `next/font` hashes the real family names. */
export interface ShareVideoFonts {
    heading: string;
    body: string;
}

export interface ShareVideoFrameMeta {
    /** Without the leading `@`. */
    handle: string;
    title: string;
    /** Square-cropped at draw time. `null` draws initials instead. */
    avatar: CanvasImageSource | null;
    avatarSize: { width: number; height: number } | null;
    /**
     * Antiphony's `embed.transcript.segments` run through `layoutCaptions` (for
     * the same format), so each cue fits the caption box. Empty draws no
     * captions, and the layout gives their space to the dot and the waveform.
     */
    segments: readonly TranscriptSegment[];
    /** End-card link line, from `endCardLink`. */
    link: string;
    fonts: ShareVideoFonts;
    /** Frame shape; square when omitted. The canvas must already be this size. */
    format?: ShareVideoFormatId;
    /**
     * 0–1 bars from `waveformBars`, drawn as the progress strip when there are
     * no captions. Omitted, a plain progress bar is drawn instead.
     */
    waveform?: readonly number[];
}

type FrameContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/**
 * Four rings, each living 2.4 s: spaced far enough apart to read as separate
 * waves at feed size (six bunched into a halo), and slow enough to stay calm.
 */
const RIPPLE_COUNT = 4;
const RIPPLE_LIFE_MS = 2400;

const captionFont = (m: FormatMetrics, body: string) => `600 ${m.captionSize}px ${body}`;

/**
 * Cut the transcript into cues that each fit the caption box whole
 * (`chunkCaptions`), measured in the caption font of `format`. Needs the fonts
 * loaded; the context's own font is restored afterwards.
 */
export function layoutCaptions(
    ctx: FrameContext,
    segments: readonly TranscriptSegment[],
    fonts: ShareVideoFonts,
    format?: ShareVideoFormatId,
): TranscriptSegment[] {
    const m = formatMetrics(shareVideoFormat(format));
    ctx.save();
    ctx.font = captionFont(m, fonts.body);
    const cues = chunkCaptions(segments, m.captionWidth, m.captionMaxLines, (s) => ctx.measureText(s).width);
    ctx.restore();
    return cues;
}

/** The fonts a frame uses, for `document.fonts.load` before the first draw. */
export function shareVideoFontFaces(fonts: ShareVideoFonts): string[] {
    return [`700 40px ${fonts.heading}`, `600 40px ${fonts.body}`, `500 24px ${fonts.body}`, `400 24px ${fonts.body}`];
}

// ---------------------------------------------------------------------------
// Per-render preparation
// ---------------------------------------------------------------------------

interface Prepared {
    m: FormatMetrics;
    layout: FrameLayout;
    title: string[];
    titleFont: string;
    handle: string;
    handleWidth: number;
    asksWidth: number;
    /** The whole lockup: tile, gap, wordmark. */
    markWidth: number;
    markFont: string;
    link: string[];
    linkFont: string;
    hasCaptions: boolean;
    /** Wrapped lines per cue, filled the first time each cue is shown. */
    cueLines: Map<string, string[]>;
    mic: Path2D | null;
    speaking: Path2D | null;
}

const prepared = new WeakMap<ShareVideoFrameMeta, Prepared>();

/**
 * The lucide microphone the OG card's reply ring carries, on its 24-unit grid.
 * Path2D parses SVG path data, so it is the same drawing, built once.
 */
function micPath(): Path2D | null {
    if (typeof Path2D !== 'function') return null;
    const p = new Path2D('M12 2.5a3 3 0 0 1 3 3V11a3 3 0 0 1-6 0V5.5a3 3 0 0 1 3-3Z');
    p.addPath(new Path2D('M18.5 10.5v.5a6.5 6.5 0 0 1-13 0v-.5'));
    p.addPath(new Path2D('M12 17.5v4'));
    return p;
}

/**
 * Lucide's `audio-lines` on the same 24-unit grid: the listen dot's face when
 * the creator has no avatar. Initials read as a placeholder in the frame that
 * becomes the feed thumbnail; this reads as what the dot means — a voice.
 */
function speakingPath(): Path2D | null {
    if (typeof Path2D !== 'function') return null;
    return new Path2D('M2 10v3M6 6v11M10 3v18M14 8v7M18 5v13M22 10v3');
}

/** Gap between the app tile and the wordmark, as a multiple of the wordmark size. */
const MARK_GAP = 0.32;

/**
 * The Vox Pop lockup: the app tile (`favicon.svg`, drawn from its 64-unit
 * source — coral rounded square, listen dot over reply ring, in white) and the
 * Arvo wordmark in ink. `left` is the tile's left edge; the wordmark sits on
 * `baseline`, the tile centred on its cap height.
 */
function drawLockup(
    ctx: FrameContext,
    left: number,
    baseline: number,
    size: number,
    font: string,
): void {
    const C = SHARE_VIDEO_COLORS;
    const t = size * MARK_TILE;
    const top = baseline - size * 0.36 - t / 2;
    const u = t / 64;
    const cx = left + t / 2;
    ctx.fillStyle = C.brand;
    ctx.beginPath();
    ctx.roundRect(left, top, t, t, 14 * u);
    ctx.fill();
    ctx.fillStyle = C.onBrand;
    ctx.beginPath();
    ctx.arc(cx, top + 19 * u, 10 * u, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = C.onBrand;
    ctx.lineWidth = 4 * u;
    ctx.beginPath();
    ctx.arc(cx, top + 45 * u, 8 * u, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = C.ink;
    ctx.font = font;
    ctx.textAlign = 'left';
    ctx.fillText(WORDMARK, left + t + size * MARK_GAP, baseline);
}

function prepare(ctx: FrameContext, meta: ShareVideoFrameMeta): Prepared {
    const cached = prepared.get(meta);
    if (cached) return cached;

    const { heading, body } = meta.fonts;
    const m = formatMetrics(shareVideoFormat(meta.format));
    const measureIn = (font: string) => (s: string) => {
        ctx.font = font;
        return ctx.measureText(s).width;
    };
    ctx.save();

    const title = fitTitle(meta.title, m, (size) => measureIn(`700 ${size}px ${heading}`));
    const hasCaptions = meta.segments.length > 0;

    // The link: whole at full size, else split at a `/` where the format has
    // room for two lines, else shrunk to fit, else ellipsized.
    const linkWidth = m.width - 2 * m.side;
    const linkFontAt = (size: number) => `600 ${size}px ${body}`;
    let link = splitLink(meta.link, linkWidth, m.endLinkMaxLines, measureIn(linkFontAt(m.endLinkSize)));
    let linkSize = m.endLinkSize;
    if (!link) {
        linkSize = fitSize(meta.link, linkWidth, m.endLinkSize, m.endLinkMinSize, (s) => measureIn(linkFontAt(s)));
        link = [fitSingleLine(meta.link, linkWidth, measureIn(linkFontAt(linkSize)))];
    }

    const layout = computeFrameLayout(m, title, hasCaptions, link.length);

    // Header: the lockup is fixed; `asks` never shrinks; the handle
    // ellipsizes into what is left, so a long handle can't collide with it.
    const markFont = `700 ${m.markSize}px ${heading}`;
    const markWidth = m.markSize * (MARK_TILE + MARK_GAP) + measureIn(markFont)(WORDMARK);
    const asksWidth = measureIn(`400 ${m.handleSize}px ${body}`)(' asks');
    const handleFont = `500 ${m.handleSize}px ${body}`;
    const handleRoom = m.width - 2 * m.side - markWidth - m.markSize * 1.2 - asksWidth;
    const handle = fitSingleLine(`@${meta.handle}`, handleRoom, measureIn(handleFont));
    const handleWidth = measureIn(handleFont)(handle);

    ctx.restore();
    const p: Prepared = {
        m,
        layout,
        title: title.lines,
        titleFont: `700 ${title.size}px ${heading}`,
        handle,
        handleWidth,
        asksWidth,
        markWidth,
        markFont,
        link,
        linkFont: linkFontAt(linkSize),
        hasCaptions,
        cueLines: new Map(),
        mic: micPath(),
        speaking: speakingPath(),
    };
    prepared.set(meta, p);
    return p;
}

// ---------------------------------------------------------------------------
// The frame
// ---------------------------------------------------------------------------

const lerp = (a: number, b: number, x: number) => a + (b - a) * x;

/**
 * @param t        seconds since the start of the video
 * @param audioSeconds length of the audio; the end card follows it
 * @param amp      this frame's audio amplitude, 0–1
 */
export function drawShareVideoFrame(
    ctx: FrameContext,
    t: number,
    audioSeconds: number,
    amp: number,
    meta: ShareVideoFrameMeta,
): void {
    const C = SHARE_VIDEO_COLORS;
    const P = prepare(ctx, meta);
    const L = P.layout;
    const { m } = P;
    const { heading, body } = meta.fonts;
    const ms = t * 1000;
    const inAudio = t < audioSeconds;
    const outro = outroState(t, audioSeconds);
    const level = inAudio ? Math.max(0, Math.min(1, amp)) : 0;

    ctx.save();
    ctx.globalAlpha = 1;
    ctx.fillStyle = C.ground;
    ctx.fillRect(0, 0, L.width, L.height);
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';

    // --- Header: "@handle asks" left, the lockup right ----------------------
    ctx.fillStyle = C.brand;
    ctx.font = `500 ${m.handleSize}px ${body}`;
    ctx.fillText(P.handle, L.side, L.headerBaseline);
    ctx.fillStyle = C.muted;
    ctx.font = `400 ${m.handleSize}px ${body}`;
    ctx.fillText(' asks', L.side + P.handleWidth, L.headerBaseline);
    // The header lockup hands over to the end card's sign-off: it fades out
    // as the sign-off fades in, so the brand is on screen once, never twice.
    if (outro.text < 1) {
        ctx.globalAlpha = 1 - outro.text;
        drawLockup(ctx, L.width - L.side - P.markWidth, L.headerBaseline, m.markSize, P.markFont);
        ctx.globalAlpha = 1;
    }

    // --- The question ----------------------------------------------------
    ctx.fillStyle = C.ink;
    ctx.font = P.titleFont;
    P.title.forEach((line, i) => ctx.fillText(line, L.side, L.titleBaselines[i]));

    // --- Stage: ripples, listen dot, and on the end card the reply dot ------
    const { dot, end } = L;
    ctx.save();
    // Belt and braces: the radii below already stay inside the stage
    // (`layout.test.ts` proves it); the clip guarantees it.
    ctx.beginPath();
    ctx.rect(0, L.stage.top, L.width, L.stage.bottom - L.stage.top);
    ctx.clip();

    const cx = lerp(dot.cx, end.listenCx, outro.move);
    const baseR = lerp(dot.r, end.r, outro.move);

    if (outro.audio > 0) {
        // Ripples: faint, travelling further when the voice is louder, never
        // past the stage edge (`ringMax`), fading as they go so the edge is
        // never visible as a line.
        const travel = dot.ringMax - dot.r * DOT_MAX_SWELL;
        ctx.strokeStyle = C.brand;
        ctx.lineWidth = 3;
        for (let k = 0; k < RIPPLE_COUNT; k++) {
            const age = (ms / RIPPLE_LIFE_MS + k / RIPPLE_COUNT) % 1;
            const r = dot.r * DOT_MAX_SWELL + age * travel * (0.55 + 0.45 * level);
            ctx.globalAlpha = outro.audio * (1 - age) * (0.22 + 0.5 * level);
            ctx.beginPath();
            ctx.arc(cx, dot.cy, r, 0, Math.PI * 2);
            ctx.stroke();
        }
        ctx.globalAlpha = 1;
    }

    // The connector, drawn first so the dots sit over its ends.
    if (outro.move > 0) {
        ctx.globalAlpha = outro.move;
        ctx.strokeStyle = C.rule;
        ctx.lineWidth = Math.max(3, end.r * 0.05);
        ctx.lineCap = 'round';
        const reach = end.replyCx - end.listenCx - 2 * end.r;
        ctx.beginPath();
        ctx.moveTo(end.listenCx + end.r + reach * 0.22, dot.cy);
        ctx.lineTo(end.replyCx - end.r - reach * 0.22, dot.cy);
        ctx.stroke();
        ctx.globalAlpha = 1;
    }

    // The listen dot: heartbeat + amplitude while the prompt plays; it goes
    // still on the end card, where the reply dot takes over the heartbeat.
    const swell = 1 + 0.045 * heartbeat(ms) * (1 - outro.move) + 0.07 * level;
    const r = baseR * swell;
    ctx.fillStyle = C.brand;
    ctx.beginPath();
    ctx.arc(cx, dot.cy, r, 0, Math.PI * 2);
    ctx.fill();
    drawFace(ctx, meta, P.speaking, cx, dot.cy, r);

    // The reply dot: empty and waiting. It fades in only once the listen dot
    // has made room (from 40% of the move), so the two never overlap, then
    // takes over the heartbeat — gentler than the listen dot's.
    const arrive = Math.max(0, (outro.move - 0.4) / 0.6);
    if (arrive > 0) {
        const breathe = 1 + 0.035 * heartbeat(Math.max(0, (outro.since - 0.9) * 1000)) * arrive;
        const rr = end.r * lerp(0.85, 1, arrive) * breathe;
        ctx.globalAlpha = arrive;
        ctx.strokeStyle = C.brand;
        ctx.lineWidth = end.r * 0.13;
        ctx.beginPath();
        ctx.arc(end.replyCx, dot.cy, rr - ctx.lineWidth / 2, 0, Math.PI * 2);
        ctx.stroke();
        if (P.mic) {
            // The icon is drawn on a 24-unit grid at a 2-unit stroke.
            const s = (rr * 0.82) / 24;
            ctx.save();
            ctx.translate(end.replyCx - 12 * s, dot.cy - 12 * s);
            ctx.scale(s, s);
            ctx.lineWidth = 2;
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            ctx.stroke(P.mic);
            ctx.restore();
        }
        ctx.globalAlpha = 1;
    }
    ctx.restore();

    // --- Foot: captions or waveform, then the end-card text ------------------
    ctx.textAlign = 'center';
    if (outro.audio > 0) {
        ctx.globalAlpha = outro.audio;
        if (P.hasCaptions) {
            const caption = captionForFrame(meta.segments, Math.min(ms, audioSeconds * 1000 - 1));
            if (caption) {
                ctx.fillStyle = C.ink;
                ctx.font = captionFont(m, body);
                let lines = P.cueLines.get(caption);
                if (!lines) {
                    // Cues arrive pre-chunked to fit (`layoutCaptions`); the
                    // clamp only guards a caller that skipped that.
                    const measure = (s: string) => ctx.measureText(s).width;
                    lines = clampLines(caption, m.captionWidth, m.captionMaxLines, measure);
                    if (lines.length > 1 && !lines[lines.length - 1].endsWith('…')) {
                        lines = balancedWrap(caption, m.captionWidth, measure);
                    }
                    P.cueLines.set(caption, lines);
                }
                // Top-aligned: the first line never moves between one- and
                // two-line cues, so the eye goes back to the same place.
                lines.forEach((line, j) => ctx.fillText(line, L.width / 2, L.captionBaselines[j]));
            }
        } else if (meta.waveform && meta.waveform.length > 0) {
            drawWaveform(ctx, L, meta.waveform, Math.min(1, t / audioSeconds));
        }
        ctx.globalAlpha = 1;
    }

    if (outro.text > 0) {
        ctx.globalAlpha = outro.text;
        ctx.fillStyle = C.ink;
        ctx.font = `700 ${m.endHeadingSize}px ${heading}`;
        ctx.fillText('Reply with your voice', L.width / 2, end.headingBaseline);
        ctx.fillStyle = C.brand;
        ctx.font = P.linkFont;
        P.link.forEach((line, i) => ctx.fillText(line, L.width / 2, end.linkBaseline + i * end.linkLine));
        // The sign-off: the lockup centred under the link. `markTop` is the
        // tile's top; the wordmark's baseline follows from it the way
        // drawLockup places the tile from the baseline.
        const tile = m.markSize * MARK_TILE;
        const markBaseline = end.markTop + tile / 2 + m.markSize * 0.36;
        drawLockup(ctx, (L.width - P.markWidth) / 2, markBaseline, m.markSize, P.markFont);
        ctx.textAlign = 'center';
        ctx.globalAlpha = 1;
    }
    ctx.textAlign = 'left';

    // Progress along the bottom edge, unless the waveform strip is showing it.
    const stripShown = !P.hasCaptions && meta.waveform && meta.waveform.length > 0;
    if (!stripShown && outro.audio > 0 && audioSeconds > 0) {
        ctx.globalAlpha = outro.audio;
        ctx.fillStyle = C.brand;
        ctx.fillRect(0, L.progress.y, L.width * Math.min(1, t / audioSeconds), L.progress.h);
        ctx.globalAlpha = 1;
    }
    ctx.restore();
}

/** The avatar, square-cropped into the dot, or the speaking glyph. */
function drawFace(
    ctx: FrameContext,
    meta: ShareVideoFrameMeta,
    speaking: Path2D | null,
    cx: number,
    cy: number,
    r: number,
): void {
    // The avatar sits inside a brand-red rim, as on the OG card (196 in 220).
    const inner = r * 0.89;
    if (meta.avatar && meta.avatarSize) {
        const { width, height } = meta.avatarSize;
        const side = Math.min(width, height);
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, inner, 0, Math.PI * 2);
        ctx.clip();
        ctx.drawImage(
            meta.avatar,
            (width - side) / 2,
            (height - side) / 2,
            side,
            side,
            cx - inner,
            cy - inner,
            inner * 2,
            inner * 2,
        );
        ctx.restore();
        return;
    }
    if (!speaking) return;
    // The glyph spans ~0.9 r, drawn on its 24-unit grid at a 2-unit stroke.
    const s = (r * 0.9) / 24;
    ctx.save();
    ctx.translate(cx - 12 * s, cy - 12 * s);
    ctx.scale(s, s);
    ctx.strokeStyle = SHARE_VIDEO_COLORS.onBrand;
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.stroke(speaking);
    ctx.restore();
}

/**
 * The no-transcript foot: the prompt's waveform as rounded bars, the played
 * part in brand red. Crisp flat shapes — they survive H.264 at this bitrate
 * where a gradient would band.
 */
function drawWaveform(
    ctx: FrameContext,
    L: FrameLayout,
    bars: readonly number[],
    progress: number,
): void {
    const left = L.side;
    const span = L.width - 2 * L.side;
    const pitch = span / bars.length;
    const barW = Math.max(3, pitch * 0.5);
    const mid = (L.foot.top + L.foot.bottom) / 2;
    const maxH = (L.foot.bottom - L.foot.top) * 0.8;
    for (let i = 0; i < bars.length; i++) {
        const h = Math.max(barW, bars[i] * maxH);
        const x = left + i * pitch + (pitch - barW) / 2;
        ctx.fillStyle = (i + 0.5) / bars.length <= progress ? SHARE_VIDEO_COLORS.brand : SHARE_VIDEO_COLORS.track;
        ctx.beginPath();
        ctx.roundRect(x, mid - h / 2, barW, h, barW / 2);
        ctx.fill();
    }
}
