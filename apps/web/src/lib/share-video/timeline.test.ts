import { describe, expect, it } from 'vitest';
import {
    CAPTION_HOLD_MS,
    HEARTBEAT_CYCLE_MS,
    HEARTBEAT_DUB_OFFSET_MS,
    SHARE_VIDEO,
    SOCIAL_VIDEO_MAX_SECONDS_UNVERIFIED,
    amplitudeFromSamples,
    amplitudeFromWaveform,
    audioFrameCount,
    captionAt,
    chunkCaptions,
    clampLines,
    classifyLength,
    endCardLink,
    formatClock,
    heartbeat,
    initialsFor,
    wrapLines,
} from './timeline';
import { shareVideoFilename } from './render';

/** Monospace stand-in for `ctx.measureText`: 10 units per character. */
const mono = (s: string) => s.length * 10;

describe('heartbeat', () => {
    it('peaks on the lub, beats again on the dub, and rests before the next cycle', () => {
        expect(heartbeat(0)).toBe(1);
        const beforeDub = heartbeat(HEARTBEAT_DUB_OFFSET_MS - 1);
        const onDub = heartbeat(HEARTBEAT_DUB_OFFSET_MS);
        expect(onDub).toBeGreaterThan(beforeDub);
        expect(onDub).toBeLessThanOrEqual(1);
        expect(heartbeat(HEARTBEAT_CYCLE_MS - 1)).toBeLessThan(0.01);
    });

    it('repeats every cycle and stays within 0–1', () => {
        for (const ms of [0, 90, 170, 400, 1000]) {
            expect(heartbeat(ms + HEARTBEAT_CYCLE_MS * 3)).toBeCloseTo(heartbeat(ms), 10);
        }
        for (let ms = 0; ms < HEARTBEAT_CYCLE_MS; ms += 10) {
            const h = heartbeat(ms);
            expect(h).toBeGreaterThanOrEqual(0);
            expect(h).toBeLessThanOrEqual(1);
        }
    });
});

describe('amplitudeFromWaveform', () => {
    it('produces one value per audio frame, normalized so the loudest is 1', () => {
        const amps = amplitudeFromWaveform([0.1, 0.5, 0.25], 2, 30);
        expect(amps.length).toBe(audioFrameCount(2, 30));
        expect(Math.max(...amps)).toBeCloseTo(1, 5);
        expect(Math.min(...amps)).toBeGreaterThan(0);
    });

    it('follows the shape of the peaks over time', () => {
        const amps = amplitudeFromWaveform([0, 0, 1, 0, 0], 5, 10);
        const mid = amps[Math.floor(amps.length / 2)];
        expect(mid).toBeCloseTo(1, 1);
        expect(amps[0]).toBeLessThan(0.1);
        expect(amps[amps.length - 1]).toBeLessThan(0.1);
    });

    it('returns silence for an empty or all-zero waveform', () => {
        expect(Array.from(amplitudeFromWaveform([], 1, 30))).toEqual(Array.from({ length: 30 }, () => 0));
        expect(Math.max(...amplitudeFromWaveform([0, 0], 1, 30))).toBe(0);
    });
});

describe('amplitudeFromSamples', () => {
    it('computes per-frame RMS, normalized to the loudest frame', () => {
        const sr = 300; // 10 samples per frame at 30 fps
        const samples = new Float32Array(sr); // 1 second
        samples.fill(0.5, 0, 10); // frame 0 loud
        samples.fill(0.25, 10, 20); // frame 1 half as loud
        const amps = amplitudeFromSamples(samples, sr, 30);
        expect(amps.length).toBe(30);
        expect(amps[0]).toBeCloseTo(1, 5);
        expect(amps[1]).toBeCloseTo(0.5, 5);
        expect(amps[2]).toBe(0);
    });
});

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

describe('labels', () => {
    it('formats m:ss', () => {
        expect(formatClock(0)).toBe('0:00');
        expect(formatClock(9.9)).toBe('0:09');
        expect(formatClock(75)).toBe('1:15');
    });

    it('takes initials from the handle', () => {
        expect(initialsFor('@samplestudio')).toBe('SA');
        expect(initialsFor('a.bsky.social')).toBe('AB');
        expect(initialsFor('')).toBe('VP');
    });

    it('builds the end-card link from the public host', () => {
        expect(endCardLink('https://voxpop.audio/@sam/abc', 'sam')).toBe('voxpop.audio/@sam');
        expect(endCardLink('not a url', '@sam')).toBe('@sam');
    });

    it('names the download safely', () => {
        expect(shareVideoFilename('@Sam.Studio', 'What’s one tip? / for guests')).toBe(
            'voxpop-samstudio-whats-one-tip-for-guests.mp4',
        );
    });
});

describe('classifyLength', () => {
    it('treats prompts under the capture cap as normal', () => {
        expect(classifyLength(30_000).kind).toBe('ok');
        expect(classifyLength(90_000).kind).toBe('ok');
    });

    it('flags legacy prompts over 90 s', () => {
        expect(classifyLength(120_000).kind).toBe('long');
    });

    it('refuses anything past the assumed ceiling, counting the end card', () => {
        const ceilingMs = SOCIAL_VIDEO_MAX_SECONDS_UNVERIFIED * 1000;
        expect(classifyLength(ceilingMs - SHARE_VIDEO.outroSeconds * 1000).kind).toBe('long');
        expect(classifyLength(ceilingMs).kind).toBe('too-long');
    });

    it('defers when the duration is unknown', () => {
        expect(classifyLength(undefined).kind).toBe('unknown');
    });
});
