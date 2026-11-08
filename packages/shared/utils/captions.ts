import type { TranscriptSegment } from '../types/audio';

/**
 * Caption timing and text layout for Antiphony's time-coded transcripts
 * (`embed.transcript.segments`), shared by every surface that shows a prompt's
 * words in step with its audio: the share video burns them into frames
 * (`apps/web/src/lib/share-video/draw.ts`), the public prompt page shows them
 * under the dots while the prompt plays
 * (`apps/public/src/components/public/PromptCaption.tsx`).
 *
 * One module so both surfaces cut the same transcript into the same cues at
 * the same instants: a creator who previews the share video and then opens
 * their own page sees the same captions. Pure and DOM-free: the caller passes
 * a `MeasureText` for its own font (canvas `measureText` for the video, a
 * character-count estimate for the page).
 */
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
