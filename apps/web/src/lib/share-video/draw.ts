import { darkTokens, lightTokens } from '@vox-pop/design-tokens/tokens';
import type { TranscriptSegment } from 'shared/types/audio';
import {
    SHARE_VIDEO,
    captionAt,
    chunkCaptions,
    clampLines,
    formatClock,
    heartbeat,
    initialsFor,
} from './timeline';

/**
 * Draws one frame of the prompt share video onto a 720×720 canvas.
 *
 * The composition is the owner-approved mockup, ported from the Phase 1 spike:
 * a dark ground, `@handle` and the voxpop mark on top, the question in Arvo,
 * one solid brand-red listen dot holding the creator's avatar, pulsing with a
 * lub-dub heartbeat plus the audio, faint ripple rings, burned-in captions,
 * elapsed / total time over a thin progress bar — then an end card.
 *
 * Layout is authored on a 540-unit square (the mockup's size) and scaled up,
 * so every coordinate below matches the design file one-to-one.
 */

const DESIGN = 540;
const SCALE = SHARE_VIDEO.width / DESIGN;

/**
 * Canvas can't read CSS variables, so the colors come from the token export
 * (`specs/design-system.md` § "Canvas and CSS Variables"). The video is always
 * dark, like the OG card: dark ground and ink, with the LIGHT-register brand
 * red (`--primary` 12 86% 44%) as the fill — the dark-register coral is the
 * old orange and is never used here.
 */
export const SHARE_VIDEO_COLORS = {
    ground: `hsl(${darkTokens.background})`,
    ink: `hsl(${darkTokens.foreground})`,
    muted: `hsl(${darkTokens.mutedForeground})`,
    brand: `hsl(${lightTokens.primary})`,
    onBrand: `hsl(${lightTokens.primaryForeground})`,
} as const;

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
     * Antiphony's `embed.transcript.segments` run through `layoutCaptions`, so
     * each cue fits the caption box. Empty draws no captions.
     */
    segments: readonly TranscriptSegment[];
    /** End-card link line, e.g. `voxpop.audio/@handle`. */
    link: string;
    fonts: ShareVideoFonts;
}

export type FrameContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

const RIPPLE_COUNT = 6;
const RIPPLE_LIFE_MS = 1900;
const DOT = { cx: 270, cy: 280, r: 84, avatarR: 74, reach: 140 } as const;

/** Burned-in caption box, in design units. `size` is the font size in px. */
export const CAPTION = { size: 25, maxWidth: 460, maxLines: 2 } as const;

/**
 * Cut the transcript into cues that each fit the caption box whole
 * (`chunkCaptions`), measured in the caption font. Needs the fonts loaded; the
 * context's own font is restored afterwards.
 */
export function layoutCaptions(
    ctx: FrameContext,
    segments: readonly TranscriptSegment[],
    fonts: ShareVideoFonts,
): TranscriptSegment[] {
    ctx.save();
    ctx.font = `${CAPTION.size}px ${fonts.body}`;
    const cues = chunkCaptions(segments, CAPTION.maxWidth, CAPTION.maxLines, (s) => ctx.measureText(s).width);
    ctx.restore();
    return cues;
}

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
    const { heading, body } = meta.fonts;
    const ms = t * 1000;
    const inAudio = t < audioSeconds;
    const handle = `@${meta.handle}`;

    ctx.save();
    ctx.globalAlpha = 1;
    ctx.fillStyle = C.ground;
    ctx.fillRect(0, 0, SHARE_VIDEO.width, SHARE_VIDEO.height);
    ctx.scale(SCALE, SCALE);
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';

    // Header: @handle left, dot + "voxpop" right.
    ctx.fillStyle = C.brand;
    ctx.font = `500 17px ${body}`;
    ctx.fillText(handle, 36, 50);
    ctx.font = `14px ${body}`;
    const markWidth = ctx.measureText('voxpop').width;
    ctx.fillStyle = C.muted;
    ctx.fillText('voxpop', 504 - markWidth, 49);
    ctx.fillStyle = C.brand;
    ctx.beginPath();
    ctx.arc(504 - markWidth - 12, 44.5, 5.5, 0, Math.PI * 2);
    ctx.fill();

    // The question — up to three lines of Arvo, cut with an ellipsis beyond.
    ctx.fillStyle = C.ink;
    ctx.font = `700 23px ${heading}`;
    const titleLines = clampLines(meta.title, 468, 3, (s) => ctx.measureText(s).width);
    titleLines.forEach((line, i) => ctx.fillText(line, 36, 84 + i * 29));

    // Ripple rings — faint, expanding further when the voice is louder.
    for (let k = 0; k < RIPPLE_COUNT; k++) {
        const age = (ms / RIPPLE_LIFE_MS + k / RIPPLE_COUNT) % 1;
        const r = DOT.r + age * DOT.reach * (0.5 + 0.5 * amp);
        ctx.globalAlpha = (1 - age) * (0.1 + 0.45 * amp);
        ctx.strokeStyle = C.brand;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(DOT.cx, DOT.cy, r, 0, Math.PI * 2);
        ctx.stroke();
    }
    ctx.globalAlpha = 1;

    // The listen dot: heartbeat + amplitude. The heartbeat keeps going over the
    // end card so the frame never goes dead.
    const scale = 1 + 0.045 * heartbeat(ms) + 0.07 * (inAudio ? amp : 0);
    ctx.fillStyle = C.brand;
    ctx.beginPath();
    ctx.arc(DOT.cx, DOT.cy, DOT.r * scale, 0, Math.PI * 2);
    ctx.fill();

    if (meta.avatar && meta.avatarSize) {
        const { width, height } = meta.avatarSize;
        const side = Math.min(width, height);
        const d = DOT.avatarR * 2 * scale;
        ctx.save();
        ctx.beginPath();
        ctx.arc(DOT.cx, DOT.cy, DOT.avatarR * scale, 0, Math.PI * 2);
        ctx.clip();
        ctx.drawImage(
            meta.avatar,
            (width - side) / 2,
            (height - side) / 2,
            side,
            side,
            DOT.cx - d / 2,
            DOT.cy - d / 2,
            d,
            d,
        );
        ctx.restore();
    } else {
        ctx.fillStyle = C.onBrand;
        ctx.font = `700 44px ${heading}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(initialsFor(meta.handle), DOT.cx, DOT.cy + 2);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';
    }

    if (inAudio) {
        const caption = meta.segments.length ? captionAt(meta.segments, ms) : null;
        if (caption) {
            ctx.fillStyle = C.ink;
            ctx.textAlign = 'center';
            ctx.font = `${CAPTION.size}px ${body}`;
            // Cues arrive pre-chunked to fit (`layoutCaptions`); the clamp only
            // guards a caller that skipped that.
            const lines = clampLines(caption, CAPTION.maxWidth, CAPTION.maxLines, (s) =>
                ctx.measureText(s).width,
            );
            lines.forEach((line, j) => ctx.fillText(line, 270, 486 - (lines.length - 1 - j) * 32));
            ctx.textAlign = 'left';
        }
        ctx.fillStyle = C.muted;
        ctx.font = `13px ${body}`;
        const clock = `${formatClock(t)} / ${formatClock(audioSeconds)}`;
        ctx.fillText(clock, 504 - ctx.measureText(clock).width, 522);
        ctx.fillStyle = C.brand;
        ctx.fillRect(0, 537, DESIGN * Math.min(1, t / audioSeconds), 3);
    } else {
        // End card, fading in over 0.6 s.
        ctx.globalAlpha = Math.min(1, (t - audioSeconds) / 0.6);
        ctx.textAlign = 'center';
        ctx.fillStyle = C.ink;
        ctx.font = `700 28px ${heading}`;
        ctx.fillText('Answer with your voice', 270, 470);
        ctx.fillStyle = C.brand;
        ctx.font = `500 19px ${body}`;
        ctx.fillText(meta.link, 270, 502);
        ctx.globalAlpha = 1;
        ctx.textAlign = 'left';
    }
    ctx.restore();
}
