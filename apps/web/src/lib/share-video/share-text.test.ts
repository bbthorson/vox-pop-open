// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { PROMPT_MAX_DURATION_MS } from 'shared/types/audio-limits';
import {
    ALT_TEXT_MAX_CHARS,
    formatVttTime,
    segmentsToWebVtt,
    shareVideoAltText,
    WEBVTT_MAX_BYTES,
} from './share-text';

describe('shareVideoAltText', () => {
    it('joins the title and the transcript, collapsing whitespace', () => {
        expect(shareVideoAltText('  A tip \n for guests ', 'Be\n\n  kind.')).toBe('A tip for guests. Be kind.');
    });

    it('falls back to whichever part exists', () => {
        expect(shareVideoAltText('Title', undefined)).toBe('Title');
        expect(shareVideoAltText('', 'Only words')).toBe('Only words');
        expect(shareVideoAltText('', '')).toBe('');
    });

    it('truncates on a word boundary with an ellipsis, within the limit', () => {
        const out = shareVideoAltText('T', 'alpha beta gamma delta', 16);
        expect(out).toBe('T. alpha beta…');
        expect(out.length).toBeLessThanOrEqual(16);
    });

    it('leaves text at the limit alone', () => {
        const text = 'x'.repeat(10);
        expect(shareVideoAltText(text, '', 10)).toBe(text);
    });

    it('cuts one over-long word hard rather than returning nothing', () => {
        expect(shareVideoAltText('', 'x'.repeat(50), 10)).toBe(`${'x'.repeat(9)}…`);
    });

    it('stays under the default cap', () => {
        const out = shareVideoAltText('Title', 'word '.repeat(1000));
        expect(out.length).toBeLessThanOrEqual(ALT_TEXT_MAX_CHARS);
        expect(out.endsWith('…')).toBe(true);
    });
});

describe('formatVttTime', () => {
    it('writes HH:MM:SS.mmm', () => {
        expect(formatVttTime(0)).toBe('00:00:00.000');
        expect(formatVttTime(61_005)).toBe('00:01:01.005');
        expect(formatVttTime(3_723_450)).toBe('01:02:03.450');
    });
});

describe('segmentsToWebVtt', () => {
    it('writes a header and one cue per segment', () => {
        const vtt = segmentsToWebVtt([
            { startMs: 0, endMs: 1500, text: 'Hello there' },
            { startMs: 1500, endMs: 3000, text: 'Second cue' },
        ]);
        expect(vtt).toBe(
            'WEBVTT\n\n00:00:00.000 --> 00:00:01.500\nHello there\n\n00:00:01.500 --> 00:00:03.000\nSecond cue\n',
        );
    });

    it('makes cue text safe', () => {
        const vtt = segmentsToWebVtt([{ startMs: 0, endMs: 1000, text: 'a --> b <i> & c' }]);
        expect(vtt).toContain('a --&gt; b &lt;i&gt; &amp; c');
        expect(vtt.match(/-->/g)).toHaveLength(1);
    });

    it('does not let a blank line end a cue early', () => {
        expect(segmentsToWebVtt([{ startMs: 0, endMs: 1000, text: 'one\n\ntwo' }])).toContain('\none two\n');
    });

    it('skips empty-text and zero-length segments', () => {
        const vtt = segmentsToWebVtt([
            { startMs: 0, endMs: 1000, text: '   ' },
            { startMs: 1000, endMs: 1000, text: 'zero' },
            { startMs: 2000, endMs: 1000, text: 'backwards' },
            { startMs: 2000, endMs: 3000, text: 'kept' },
        ]);
        expect(vtt).toBe('WEBVTT\n\n00:00:02.000 --> 00:00:03.000\nkept\n');
    });

    it('is a valid, empty file with no segments', () => {
        expect(segmentsToWebVtt(undefined)).toBe('WEBVTT\n\n');
    });

    it('stays under the WebVTT byte limit for a dense transcript at the 90 s cap', () => {
        // Pathologically dense: fast speech (~7 words/s of 8-letter words)
        // cut into 0.5 s cues, so cue timing lines are as frequent as they
        // will be. Multi-byte text is included because the limit is bytes.
        const segments = Array.from({ length: (PROMPT_MAX_DURATION_MS / 500) | 0 }, (_, i) => ({
            startMs: i * 500,
            endMs: (i + 1) * 500,
            text: i % 2 ? 'abcdefgh abcdefgh abcdefgh abcdefgh' : 'ünïcödéé ünïcödéé ünïcödéé ünïcödéé',
        }));
        const bytes = new TextEncoder().encode(segmentsToWebVtt(segments)).length;
        expect(bytes).toBeLessThan(WEBVTT_MAX_BYTES);
    });
});
