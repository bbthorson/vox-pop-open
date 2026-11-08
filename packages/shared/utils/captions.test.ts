import { describe, expect, it } from 'vitest';
import { CAPTION_HOLD_MS, captionAt, chunkCaptions, clampLines, wrapLines } from './captions';

/** Monospace stand-in for `ctx.measureText`: 10 units per character. */
const mono = (s: string) => s.length * 10;

describe('captionAt', () => {
    const segments = [
        { startMs: 0, endMs: 1000, text: 'Hi, it’s Sam.' },
        { startMs: 1500, endMs: 3000, text: ' What would you ask? ' },
        { startMs: 5000, endMs: 6000, text: 'Tap the link.' },
    ];

    it('finds the segment covering an instant', () => {
        expect(captionAt(segments, 0)).toBe('Hi, it’s Sam.');
        expect(captionAt(segments, 2000)).toBe('What would you ask?');
        expect(captionAt(segments, 5999)).toBe('Tap the link.');
    });

    it('holds a caption briefly into a gap, then clears it', () => {
        // In the 500 ms gap before the next cue starts.
        expect(captionAt(segments, 1400)).toBe('Hi, it’s Sam.');
        expect(captionAt(segments, 3000 + CAPTION_HOLD_MS)).toBeNull();
        expect(captionAt(segments, 4500)).toBeNull();
    });

    it('shows nothing before the first segment, after the last, or with no transcript', () => {
        expect(captionAt([{ startMs: 500, endMs: 900, text: 'late' }], 100)).toBeNull();
        expect(captionAt(segments, 60_000)).toBeNull();
        expect(captionAt([], 0)).toBeNull();
    });
});

describe('chunkCaptions', () => {
    // 100 units wide, 2 lines: at most ~20 characters per cue.
    const chunk = (segments: { startMs: number; endMs: number; text: string }[]) =>
        chunkCaptions(segments, 100, 2, mono);

    it('passes a segment that already fits through untouched', () => {
        const seg = { startMs: 0, endMs: 1000, text: 'one two three four' };
        expect(chunk([seg])).toEqual([seg]);
    });

    it('splits a long segment into cues that each fit, keeping every word', () => {
        const text = 'one two three four five six seven eight nine ten';
        const cues = chunk([{ startMs: 1000, endMs: 4000, text }]);
        expect(cues.length).toBeGreaterThan(1);
        for (const cue of cues) expect(wrapLines(cue.text, 100, mono).length).toBeLessThanOrEqual(2);
        expect(cues.map((c) => c.text).join(' ')).toBe(text);
    });

    it('tiles the segment exactly, with time in proportion to length', () => {
        const cues = chunk([{ startMs: 1000, endMs: 4000, text: 'aaaa bbbb cccc dddd eeee ffff gggg hhhh' }]);
        expect(cues[0].startMs).toBe(1000);
        expect(cues.at(-1)?.endMs).toBe(4000);
        for (let i = 1; i < cues.length; i++) expect(cues[i].startMs).toBe(cues[i - 1].endMs);
        // Two equal-length cues split the span evenly.
        expect(cues.map((c) => [c.startMs, c.endMs])).toEqual([
            [1000, 2500],
            [2500, 4000],
        ]);
    });

    it('balances cues instead of leaving an orphan word on its own', () => {
        // Greedy filling would give 4 + 4 + 1 words; the last would flash by.
        const text = 'aaaa bbbb cccc dddd eeee ffff gggg hhhh iiii';
        const cues = chunk([{ startMs: 0, endMs: 9000, text }]);
        expect(cues.map((c) => c.text.split(' ').length)).toEqual([3, 3, 3]);
    });

    it('ends a cue at a sentence or a clause when one is near', () => {
        expect(chunk([{ startMs: 0, endMs: 3000, text: 'aaaa bbbb. cccc dddd eeee ffff' }]).map((c) => c.text)).toEqual([
            'aaaa bbbb.',
            'cccc dddd eeee ffff',
        ]);
        // A comma counts too, even behind a closing quote.
        expect(chunk([{ startMs: 0, endMs: 3000, text: 'aaaa bbbb,” cccc dddd eeee ffff' }]).map((c) => c.text)).toEqual([
            'aaaa bbbb,”',
            'cccc dddd eeee ffff',
        ]);
    });

    it('does not split off a tiny sentence just because it ends in a full stop', () => {
        const cues = chunk([{ startMs: 0, endMs: 3000, text: 'Hi. aaaa bbbb cccc dddd eeee' }]);
        expect(cues.map((c) => c.text)).toEqual(['Hi. aaaa bbbb', 'cccc dddd eeee']);
    });

    it('lets captionAt walk through the cues as the audio plays', () => {
        const cues = chunk([{ startMs: 0, endMs: 2000, text: 'aaaa bbbb cccc dddd eeee ffff gggg hhhh' }]);
        expect(captionAt(cues, 500)).toBe('aaaa bbbb cccc dddd');
        expect(captionAt(cues, 1500)).toBe('eeee ffff gggg hhhh');
    });
});

describe('text layout', () => {
    it('wraps greedily at the width', () => {
        expect(wrapLines('one two three four', 100, mono)).toEqual(['one two', 'three four']);
        expect(wrapLines('  spaced   out  ', 1000, mono)).toEqual(['spaced out']);
        expect(wrapLines('', 100, mono)).toEqual([]);
    });

    it('gives an over-wide word its own line rather than looping', () => {
        expect(wrapLines('a supercalifragilistic b', 50, mono)).toEqual(['a', 'supercalifragilistic', 'b']);
    });

    it('clamps to a line count and marks the cut with an ellipsis', () => {
        const lines = clampLines('one two three four five six seven', 90, 2, mono);
        expect(lines).toHaveLength(2);
        expect(lines[1].endsWith('…')).toBe(true);
        expect(mono(lines[1])).toBeLessThanOrEqual(90);
        expect(clampLines('short', 90, 2, mono)).toEqual(['short']);
    });
});
