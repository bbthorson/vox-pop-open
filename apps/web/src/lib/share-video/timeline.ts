import type { TranscriptSegment } from 'shared/types/audio';
import { PROMPT_MAX_DURATION_MS } from 'shared/types/audio-limits';
import { captionAt } from 'shared/utils/captions';

/**
 * Pure timing and layout helpers for the prompt share video
 * (`specs/future/social-video-revival.md`, Phase 2).
 *
 * Everything here is deterministic and DOM-free so it can be unit-tested; the
 * canvas drawing (`draw.ts`) and the WebCodecs encode loop (`render.ts`) are
 * thin consumers of it. The numbers are the ones the Phase 1 spike proved on
 * Android Chrome, ported rather than re-derived.
 */

/**
 * Output format. H.264 + AAC in mp4 is the one combination every network
 * takes (Bluesky also accepts WebM, but Instagram, TikTok and X are the reason
 * to keep one file in the common format). `width`/`height` are the default
 * (square) frame; `format.ts` has every shape.
 */
export const SHARE_VIDEO = {
    width: 720,
    height: 720,
    fps: 30,
    /** The "Reply with your voice" end card, after the audio ends. */
    outroSeconds: 3.5,
    /** AAC in mp4 at 48 kHz mono — the prompt is one voice. */
    sampleRate: 48_000,
    /**
     * Square video bitrate. Bluesky's web composer re-encodes files of 25 MB
     * or more, which would soften the burned-in captions, so both formats are
     * sized to stay under ~24 MB at the 90 s cap plus the end card. The
     * arithmetic is in `format.ts`; `format.test.ts` fails if a bump breaks it.
     */
    videoBitrate: 1_500_000,
    audioBitrate: 96_000,
    keyframeIntervalSeconds: 2,
    /** H.264 Constrained Baseline, level 3.1 — decodes on every phone. */
    videoCodec: 'avc1.42001f',
    /** AAC-LC. No Opus fallback: AAC in mp4 is what every network takes. */
    audioCodec: 'mp4a.40.2',
} as const;

/**
 * The longest video we will offer to render, in seconds (audio + end card).
 *
 * Bluesky's limits are verified: 10 minutes and 300 MB, from its lexicon and
 * app constants (read 2026-11-13). We keep 180 s because it is YouTube
 * Shorts' ceiling, the tightest of the networks a creator is likely to post
 * to that could be checked. Instagram, TikTok, X and Threads figures were NOT
 * confirmed from primary sources, so they play no part in this number.
 * It is the ONE place the ceiling lives (spec § 8).
 */
export const SHARE_VIDEO_MAX_SECONDS = 180;

// ---------------------------------------------------------------------------
// Motion
// ---------------------------------------------------------------------------

/** One heartbeat cycle: "lub" at 0 ms, "dub" 170 ms later, rest until 1320 ms. */
export const HEARTBEAT_CYCLE_MS = 1320;
export const HEARTBEAT_DUB_OFFSET_MS = 170;
const HEARTBEAT_DECAY_MS = 80;
const HEARTBEAT_DUB_STRENGTH = 0.7;

/**
 * The idle "lub-dub" pulse of the listen dot, 0–1. Two exponentially decaying
 * beats per cycle, the second slightly weaker — the dot reads as alive even in
 * silence, and audio amplitude is added on top of it by the caller.
 */
export function heartbeat(ms: number): number {
    const phase = ((ms % HEARTBEAT_CYCLE_MS) + HEARTBEAT_CYCLE_MS) % HEARTBEAT_CYCLE_MS;
    let h = Math.exp(-phase / HEARTBEAT_DECAY_MS);
    if (phase >= HEARTBEAT_DUB_OFFSET_MS) {
        h += HEARTBEAT_DUB_STRENGTH * Math.exp(-(phase - HEARTBEAT_DUB_OFFSET_MS) / HEARTBEAT_DECAY_MS);
    }
    return Math.min(1, h);
}

// ---------------------------------------------------------------------------
// Amplitude
// ---------------------------------------------------------------------------

/** Scale a track so its loudest frame is 1. A silent track stays all-zero. */
function normalizeToPeak(amps: Float32Array): Float32Array {
    let max = 0;
    for (const a of amps) if (a > max) max = a;
    if (max <= 0) return amps;
    for (let i = 0; i < amps.length; i++) amps[i] = Math.min(1, amps[i] / max);
    return amps;
}

/** Number of video frames that carry audio. */
export function audioFrameCount(audioSeconds: number, fps: number = SHARE_VIDEO.fps): number {
    return Math.max(0, Math.ceil(audioSeconds * fps));
}

/**
 * Per-frame amplitude (0–1) from Antiphony's waveform peaks.
 *
 * `peaks` are the already-normalized 0–1 values `PromptView.record.waveformPeaks`
 * carries (the adapter divides upstream's 0–100 by 100, as every client does),
 * spread evenly across the audio. Linearly interpolated so a ~100-peak
 * waveform still moves smoothly at 30 fps, then scaled so the loudest moment
 * drives the dot fully. Antiphony computed these against the same resolved
 * audio `url` we render, so the motion and the sound agree.
 */
export function amplitudeFromWaveform(
    peaks: readonly number[],
    audioSeconds: number,
    fps: number = SHARE_VIDEO.fps,
): Float32Array {
    const frames = audioFrameCount(audioSeconds, fps);
    const out = new Float32Array(frames);
    if (peaks.length === 0 || frames === 0) return out;
    for (let f = 0; f < frames; f++) {
        // Position of this frame's midpoint along the peak array.
        const pos = ((f + 0.5) / frames) * peaks.length - 0.5;
        const i = Math.max(0, Math.min(peaks.length - 1, Math.floor(pos)));
        const j = Math.min(peaks.length - 1, i + 1);
        const frac = Math.max(0, Math.min(1, pos - i));
        const v = peaks[i] * (1 - frac) + peaks[j] * frac;
        out[f] = Number.isFinite(v) ? Math.max(0, v) : 0;
    }
    return normalizeToPeak(out);
}

/**
 * Per-frame RMS amplitude (0–1) computed from decoded samples. The fallback
 * for a prompt whose waveform Antiphony has not produced (yet).
 */
export function amplitudeFromSamples(
    samples: Float32Array,
    sampleRate: number,
    fps: number = SHARE_VIDEO.fps,
): Float32Array {
    const frames = audioFrameCount(samples.length / sampleRate, fps);
    const out = new Float32Array(frames);
    const per = sampleRate / fps;
    for (let f = 0; f < frames; f++) {
        const a = Math.floor(f * per);
        const b = Math.min(samples.length, Math.floor((f + 1) * per));
        let sum = 0;
        for (let i = a; i < b; i++) sum += samples[i] * samples[i];
        out[f] = Math.sqrt(sum / Math.max(1, b - a));
    }
    return normalizeToPeak(out);
}

// ---------------------------------------------------------------------------
// Captions — moved to `shared/utils/captions` (shared with the public page)
// ---------------------------------------------------------------------------

export {
    CAPTION_HOLD_MS,
    captionAt,
    chunkCaptions,
    clampLines,
    wrapLines,
    type MeasureText,
} from 'shared/utils/captions';

/** `m:ss`. */
export function formatClock(seconds: number): string {
    const s = Math.max(0, Math.floor(seconds));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Two-letter fallback for the avatar: the handle's first two characters. */
export function initialsFor(handle: string): string {
    const h = handle.replace(/^@/, '').replace(/[^\p{L}\p{N}]/gu, '');
    return (h.slice(0, 2) || 'VP').toUpperCase();
}

/**
 * Longest link the end card prints in full. The card sets the link on one
 * line in the body face; at 44 characters it still sets at ~24 px or larger
 * in either format, legible in a phone feed. A longer URL would have to
 * shrink below that or wrap mid-path, so we print the profile form instead.
 */
export const END_CARD_LINK_MAX_CHARS = 44;

/**
 * The end card's link line: the prompt's public URL without its scheme, e.g.
 * `voxpop.audio/@samplestudio/3lbx2kq7zcs2a` — the spec's
 * `voxpop.audio/@handle/id` (§ 4). Built from `promptPublicUrl()` so it follows
 * whatever host and path that does.
 *
 * Falls back to the shorter profile form (`voxpop.audio/@handle`) only when the
 * full one is over {@link END_CARD_LINK_MAX_CHARS} — typically a long
 * `name.bsky.social` handle. That still leads one tap from the prompt (the
 * profile lists it), and a link nobody can read leads nowhere. The tappable,
 * exact link is in the post text either way (spec § 5).
 */
export function endCardLink(publicUrl: string, handle: string): string {
    const bare = handle.replace(/^@/, '');
    let url: URL;
    try {
        url = new URL(publicUrl);
    } catch {
        return `@${bare}`;
    }
    const full = `${url.host}${url.pathname.replace(/\/+$/, '')}`;
    if (full.length <= END_CARD_LINK_MAX_CHARS && full !== url.host) return full;
    return bare ? `${url.host}/@${bare}` : url.host;
}

// ---------------------------------------------------------------------------
// Captions on the frame
// ---------------------------------------------------------------------------

/**
 * How early the first caption may be shown, before its own start. Frame 0 is
 * the poster every network shows in the feed before anything plays; when
 * speech begins within this window, the poster carries the opening words
 * rather than an empty caption box.
 */
export const POSTER_CAPTION_LEAD_MS = 1500;

/**
 * The caption for a video frame: `captionAt`, plus the opening cue pulled
 * forward to frame 0 (see {@link POSTER_CAPTION_LEAD_MS}). Wraps the shared
 * `captionAt` rather than changing it — the public page keeps its exact timing.
 */
export function captionForFrame(segments: readonly TranscriptSegment[], tMs: number): string | null {
    const first = segments[0];
    if (first && tMs < first.startMs && first.startMs <= POSTER_CAPTION_LEAD_MS) {
        const text = first.text.trim();
        return text || null;
    }
    return captionAt(segments, tMs);
}

// ---------------------------------------------------------------------------
// Waveform strip (no-transcript videos)
// ---------------------------------------------------------------------------

/**
 * Bin per-frame amplitudes into `count` bars (each the loudest frame in its
 * bin), normalized so the tallest bar is 1. Drawn once per frame as a static
 * strip whose played part is brand red — the progress indicator for a video
 * with no captions to fill the foot.
 */
export function waveformBars(amps: ArrayLike<number>, count: number): number[] {
    const bars = Array.from({ length: Math.max(0, count) }, () => 0);
    if (amps.length === 0 || count <= 0) return bars;
    for (let b = 0; b < count; b++) {
        const a = Math.floor((b * amps.length) / count);
        const z = Math.max(a + 1, Math.floor(((b + 1) * amps.length) / count));
        let peak = 0;
        for (let i = a; i < Math.min(z, amps.length); i++) {
            const v = amps[i];
            if (Number.isFinite(v) && v > peak) peak = v;
        }
        bars[b] = peak;
    }
    const max = Math.max(...bars);
    return max > 0 ? bars.map((v) => v / max) : bars;
}

// ---------------------------------------------------------------------------
// End card
// ---------------------------------------------------------------------------

/** The listen dot slides aside and the reply dot arrives over this long. */
export const OUTRO_MOVE_SECONDS = 0.9;
/** "Reply with your voice" and the link fade in over this window, after the move starts. */
export const OUTRO_TEXT_FROM_SECONDS = 0.45;
export const OUTRO_TEXT_TO_SECONDS = 1.15;
/** Captions, ripples and progress fade out over this long once the audio ends. */
export const OUTRO_FADE_SECONDS = 0.3;

export interface OutroState {
    /** 0 → 1, eased: listen dot to the side, reply dot in. */
    move: number;
    /** 0 → 1, eased: end-card text opacity. */
    text: number;
    /** 1 → 0: captions, ripples and progress, which belong to the audio. */
    audio: number;
    /** Seconds since the end card began (0 during the audio). */
    since: number;
}

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
/** Ease-in-out (cubic): no jolt at either end, so the move reads as calm. */
export function easeInOut(x: number): number {
    const v = clamp01(x);
    return v < 0.5 ? 4 * v * v * v : 1 - (-2 * v + 2) ** 3 / 2;
}

/**
 * Where the end card is at `t`. Everything is a slow, eased crossfade or
 * slide — nothing appears in a single frame and nothing flashes — and it all
 * settles well inside the outro, so the last ~2 s are a still invitation with
 * only the reply dot breathing.
 */
export function outroState(t: number, audioSeconds: number): OutroState {
    const since = Math.max(0, t - audioSeconds);
    return {
        move: easeInOut(since / OUTRO_MOVE_SECONDS),
        text: easeInOut((since - OUTRO_TEXT_FROM_SECONDS) / (OUTRO_TEXT_TO_SECONDS - OUTRO_TEXT_FROM_SECONDS)),
        audio: 1 - clamp01(since / OUTRO_FADE_SECONDS),
        since,
    };
}

// ---------------------------------------------------------------------------
// Length policy
// ---------------------------------------------------------------------------

export type ShareVideoLength =
    /** Within today's prompt cap — the normal case. */
    | { kind: 'ok' }
    /** A legacy prompt recorded before the 90 s cap; still under the ceiling. */
    | { kind: 'long' }
    /** Longer than the share-video ceiling. Not offered. */
    | { kind: 'too-long' }
    /** No duration known yet; decided once the audio is decoded. */
    | { kind: 'unknown' };

/**
 * Classify a prompt by length before rendering (spec § 8, "legacy over-length
 * prompts"). The 90 s cap applies at capture time, so older prompts can run
 * longer than a social network will take, and the dialog has to say so rather
 * than fail at upload.
 */
export function classifyLength(audioMs: number | undefined): ShareVideoLength {
    if (audioMs === undefined || !Number.isFinite(audioMs)) return { kind: 'unknown' };
    const totalSeconds = audioMs / 1000 + SHARE_VIDEO.outroSeconds;
    if (totalSeconds > SHARE_VIDEO_MAX_SECONDS) return { kind: 'too-long' };
    if (audioMs > PROMPT_MAX_DURATION_MS) return { kind: 'long' };
    return { kind: 'ok' };
}
