import type { TranscriptSegment } from 'shared/types/audio';
import { PROMPT_MAX_DURATION_MS } from 'shared/types/audio-limits';

/**
 * Pure timing and layout helpers for the prompt share video
 * (`specs/future/social-video-revival.md`, Phase 2).
 *
 * Everything here is deterministic and DOM-free so it can be unit-tested; the
 * canvas drawing (`draw.ts`) and the WebCodecs encode loop (`render.ts`) are
 * thin consumers of it. The numbers are the ones the Phase 1 spike proved on
 * Android Chrome, ported rather than re-derived.
 */

/** Output format. H.264 + AAC is what Bluesky's video service expects. */
export const SHARE_VIDEO = {
    width: 720,
    height: 720,
    fps: 30,
    /** The "Answer with your voice" end card, after the audio ends. */
    outroSeconds: 3.5,
    /** AAC in mp4 at 48 kHz mono — the prompt is one voice. */
    sampleRate: 48_000,
    videoBitrate: 2_500_000,
    audioBitrate: 96_000,
    keyframeIntervalSeconds: 2,
    /** H.264 Constrained Baseline, level 3.1 — decodes on every phone. */
    videoCodec: 'avc1.42001f',
    /** AAC-LC. Never fall back to Opus: Bluesky wants AAC. */
    audioCodec: 'mp4a.40.2',
} as const;

/**
 * The longest video we will offer to render, in seconds (audio + end card).
 *
 * ⚠️ UNVERIFIED — this is an assumption about Bluesky's video ceiling, not a
 * documented fact. Check it against Bluesky's current video-upload docs
 * before relying on it; the spec (§ 8) deliberately refuses to be the source of
 * truth for Bluesky's size, duration and daily-quota limits. It is the ONE
 * place that assumption lives, so correcting it is a one-line change.
 */
export const SOCIAL_VIDEO_MAX_SECONDS_UNVERIFIED = 180;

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
// Captions
// ---------------------------------------------------------------------------

/**
 * How long a caption lingers into a gap before the next segment starts. Speech
 * transcripts leave short silences between cues; blanking the caption for each
 * one makes burned-in text flicker.
 */
export const CAPTION_HOLD_MS = 600;

/**
 * The caption to show at `tMs`: the segment covering that instant, or the one
 * that just ended if we are within `CAPTION_HOLD_MS` of its end. Segments are
 * Antiphony's `embed.transcript.segments` — sorted, time-coded, never
 * recomputed here.
 */
export function captionAt(segments: readonly TranscriptSegment[], tMs: number): string | null {
    let lo = 0;
    let hi = segments.length - 1;
    let last = -1;
    // Last segment whose start is <= tMs.
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (segments[mid].startMs <= tMs) {
            last = mid;
            lo = mid + 1;
        } else {
            hi = mid - 1;
        }
    }
    if (last < 0) return null;
    const seg = segments[last];
    const text = seg.text.trim();
    if (!text) return null;
    if (tMs < seg.endMs) return text;
    if (tMs < seg.endMs + CAPTION_HOLD_MS) return text;
    return null;
}

/**
 * Split each transcript segment into cues short enough to show whole.
 *
 * A transcript segment is a stretch of speech, often a full sentence or two,
 * and the frame holds only `maxLines` lines of caption. Shown as one cue, a
 * long segment would be cut with an ellipsis and the rest of what was said
 * would never appear. Instead a segment that does not fit is cut into cues of
 * at most `maxLines` lines each, choosing the cut points (`cueBreaks`) so the
 * cues are of similar length and end at punctuation where they can.
 *
 * Each cue gets a share of the segment's time proportional to its length in
 * characters, which tracks speaking time closely enough for captions. The cues
 * tile the segment exactly — the first starts at its `startMs`, the last ends
 * at its `endMs`, with no gaps between — so `captionAt` works on the result
 * unchanged.
 *
 * Run once per render, after fonts load, with the caption font's measure.
 */
export function chunkCaptions(
    segments: readonly TranscriptSegment[],
    maxWidth: number,
    maxLines: number,
    measure: MeasureText,
): TranscriptSegment[] {
    const out: TranscriptSegment[] = [];
    for (const seg of segments) {
        if (wrapLines(seg.text, maxWidth, measure).length <= maxLines) {
            out.push(seg);
            continue;
        }
        const words = seg.text.trim().split(/\s+/);
        const breaks = cueBreaks(words, (text) => wrapLines(text, maxWidth, measure).length <= maxLines);
        const cues = breaks.map((end, i) => words.slice(i === 0 ? 0 : breaks[i - 1], end).join(' '));
        const total = cues.reduce((n, c) => n + c.length, 0);
        const span = seg.endMs - seg.startMs;
        let done = 0;
        let start = seg.startMs;
        cues.forEach((text, i) => {
            done += text.length;
            const end =
                i === cues.length - 1 ? seg.endMs : Math.round(seg.startMs + (span * done) / total);
            out.push({ ...seg, startMs: start, endMs: end, text });
            start = end;
        });
    }
    return out;
}

/** A word ending a sentence or a clause, allowing closing quotes or brackets after it. */
const SENTENCE_END = /[.?!\u2026]["'\u2019\u201D)\]]*$/;
const CLAUSE_END = /(?:[,;:]["'\u2019\u201D)\]]*|[\u2013\u2014])$/;

/**
 * What it costs to end a cue after this word. Ending at a sentence is free, at
 * a clause cheap, mid-phrase dearest — weighed against cue balance below.
 */
function breakCost(word: string): number {
    if (SENTENCE_END.test(word)) return 0;
    if (CLAUSE_END.test(word)) return 0.2;
    return 0.6;
}

/**
 * Where to cut `words` into cues: the exclusive end index of each cue, the
 * last always `words.length`.
 *
 * A shortest-path search over the word boundaries. A cue may span words
 * `[i, j)` only if it `fits`; its cost is a flat 1 (so fewer cues win), plus
 * the squared deviation of its length from an even share of the text (so an
 * orphan word does not get a cue of its own, flashing by in a few hundred
 * milliseconds), plus `breakCost` of its last word (so a cue ends at a full
 * stop or comma when one is near). With the weights above, a sentence end
 * wins over a perfectly even split until the cue it leaves falls below about
 * 40% of an even share.
 */
function cueBreaks(words: readonly string[], fits: (text: string) => boolean): number[] {
    const n = words.length;
    const join = (i: number, j: number) => words.slice(i, j).join(' ');

    // reach[i]: the furthest end a cue starting at word i can take. A shorter
    // run of the same words never wraps to more lines, so every end in
    // (i, reach[i]] fits, and reach never moves backwards as i advances.
    const reach = Array.from({ length: n }, () => 0);
    let j = 1;
    for (let i = 0; i < n; i++) {
        j = Math.max(j, i + 1);
        while (j < n && fits(join(i, j + 1))) j++;
        reach[i] = j;
    }

    // The fewest cues possible sets the "even share" each cue is measured by.
    let fewest = 0;
    for (let i = 0; i < n; i = reach[i]) fewest++;
    const share = join(0, n).length / fewest;

    const best = Array.from({ length: n + 1 }, () => Infinity);
    const from = Array.from({ length: n + 1 }, () => 0);
    best[0] = 0;
    for (let i = 0; i < n; i++) {
        if (best[i] === Infinity) continue;
        for (let end = i + 1; end <= reach[i]; end++) {
            const imbalance = (join(i, end).length - share) / share;
            const cost = best[i] + 1 + imbalance * imbalance + (end < n ? breakCost(words[end - 1]) : 0);
            if (cost < best[end]) {
                best[end] = cost;
                from[end] = i;
            }
        }
    }

    const breaks: number[] = [];
    for (let end = n; end > 0; end = from[end]) breaks.unshift(end);
    return breaks;
}

// ---------------------------------------------------------------------------
// Text layout
// ---------------------------------------------------------------------------

/** Width of a string in the current font — `ctx.measureText(s).width` in practice. */
export type MeasureText = (text: string) => number;

/** Greedy word wrap. A single word wider than `maxWidth` gets its own line. */
export function wrapLines(text: string, maxWidth: number, measure: MeasureText): string[] {
    const words = text.trim().split(/\s+/).filter(Boolean);
    const lines: string[] = [];
    let line = '';
    for (const word of words) {
        const candidate = line ? `${line} ${word}` : word;
        if (line && measure(candidate) > maxWidth) {
            lines.push(line);
            line = word;
        } else {
            line = candidate;
        }
    }
    if (line) lines.push(line);
    return lines;
}

/**
 * Wrap, then keep at most `maxLines`, ending the last kept line with an
 * ellipsis when text was dropped — a long question is cut visibly, not
 * silently.
 */
export function clampLines(
    text: string,
    maxWidth: number,
    maxLines: number,
    measure: MeasureText,
): string[] {
    const lines = wrapLines(text, maxWidth, measure);
    if (lines.length <= maxLines) return lines;
    const kept = lines.slice(0, maxLines);
    let last = kept[maxLines - 1];
    while (last.length > 1 && measure(`${last}…`) > maxWidth) {
        last = last.slice(0, last.lastIndexOf(' ') > 0 ? last.lastIndexOf(' ') : last.length - 1);
    }
    kept[maxLines - 1] = `${last.replace(/[\s.,;:!?]+$/, '')}…`;
    return kept;
}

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
 * The end card's link line: the public site's host plus the creator's handle,
 * e.g. `voxpop.audio/@samplestudio`. Built from the same public URL the dialog
 * shares, so it follows whatever host `promptPublicUrl()` does.
 */
export function endCardLink(publicUrl: string, handle: string): string {
    const bare = handle.replace(/^@/, '');
    try {
        return `${new URL(publicUrl).host}/@${bare}`;
    } catch {
        return `@${bare}`;
    }
}

// ---------------------------------------------------------------------------
// Length policy
// ---------------------------------------------------------------------------

export type ShareVideoLength =
    /** Within today's prompt cap — the normal case. */
    | { kind: 'ok' }
    /** A legacy prompt recorded before the 90 s cap; still under the assumed ceiling. */
    | { kind: 'long' }
    /** Longer than the assumed social-video ceiling. Not offered. */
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
    if (totalSeconds > SOCIAL_VIDEO_MAX_SECONDS_UNVERIFIED) return { kind: 'too-long' };
    if (audioMs > PROMPT_MAX_DURATION_MS) return { kind: 'long' };
    return { kind: 'ok' };
}
