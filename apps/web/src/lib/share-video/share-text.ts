import type { TranscriptSegment } from 'shared/types/audio';

/**
 * The longest alt text we will hand over, in characters.
 *
 * Bluesky's app limit is verified at 2000 (`MAX_ALT_TEXT` in its app; the
 * lexicon sets none, read 2026-11-13). We use 2000 itself with no extra
 * margin: `shareVideoAltText` counts UTF-16 code units (`String.length`),
 * which is never fewer than the characters or graphemes a client counts, and
 * the trailing ellipsis is inside the budget. Other networks' limits were not
 * confirmed from primary sources.
 */
export const ALT_TEXT_MAX_CHARS = 2000;

/**
 * Bluesky accepts WebVTT caption files up to 20,000 bytes (verified,
 * 2026-11-13). A transcript for a prompt at the 90 s cap is a few KB, so the
 * download cannot plausibly exceed this; `share-text.test.ts` pins that with a
 * dense transcript, so a longer cap or a chattier format trips it.
 */
export const WEBVTT_MAX_BYTES = 20_000;

const collapse = (s: string): string => s.replace(/\s+/g, ' ').trim();

/**
 * Alt text for the share video: the title, then the transcript's flat text
 * (`specs/future/social-video-revival.md` § 6.2). Whitespace is collapsed, and
 * anything over `max` is cut at a word boundary and ended with an ellipsis.
 */
export function shareVideoAltText(
    title: string,
    transcription: string | undefined | null,
    max: number = ALT_TEXT_MAX_CHARS,
): string {
    const head = collapse(title);
    const body = collapse(transcription ?? '');
    const full = head && body ? `${head}. ${body}` : head || body;
    if (full.length <= max) return full;

    // Leave room for the ellipsis, then back up to the last space so no word
    // is cut in half. A single word longer than the budget is cut hard.
    const budget = Math.max(0, max - 1);
    const slice = full.slice(0, budget);
    const lastSpace = slice.lastIndexOf(' ');
    const cut = lastSpace > 0 ? slice.slice(0, lastSpace) : slice;
    return `${cut.replace(/[\s.,;:!?-]+$/, '')}…`;
}

function pad(n: number, width: number): string {
    return String(n).padStart(width, '0');
}

/** `HH:MM:SS.mmm`, as WebVTT writes a cue time. */
export function formatVttTime(ms: number): string {
    const total = Math.max(0, Math.round(ms));
    const h = Math.floor(total / 3_600_000);
    const m = Math.floor((total % 3_600_000) / 60_000);
    const s = Math.floor((total % 60_000) / 1000);
    return `${pad(h, 2)}:${pad(m, 2)}:${pad(s, 2)}.${pad(total % 1000, 3)}`;
}

/**
 * Cue text is markup-ish in WebVTT: `&` and `<` start escapes and tags, and
 * `-->` would read as a timing line. Escaping `&`, `<` and `>` covers all three.
 * Whitespace is collapsed because a blank line ends a cue.
 */
function escapeCueText(text: string): string {
    return collapse(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Antiphony's transcript segments as a WebVTT file (each segment is "the audio
 * analogue of a WebVTT cue"). Segments with no text, or that start after they
 * end or at the moment they end, are skipped. Timing is passed through as is.
 */
export function segmentsToWebVtt(segments: readonly TranscriptSegment[] | undefined): string {
    const cues: string[] = [];
    for (const seg of segments ?? []) {
        const text = escapeCueText(seg.text);
        if (!text) continue;
        const start = Math.round(seg.startMs);
        const end = Math.round(seg.endMs);
        if (!(end > start)) continue;
        cues.push(`${formatVttTime(start)} --> ${formatVttTime(end)}\n${text}`);
    }
    return `WEBVTT\n\n${cues.join('\n\n')}${cues.length ? '\n' : ''}`;
}
