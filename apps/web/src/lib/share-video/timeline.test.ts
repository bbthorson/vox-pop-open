// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
    HEARTBEAT_CYCLE_MS,
    HEARTBEAT_DUB_OFFSET_MS,
    SHARE_VIDEO,
    SHARE_VIDEO_MAX_SECONDS,
    amplitudeFromSamples,
    amplitudeFromWaveform,
    audioFrameCount,
    END_CARD_LINK_MAX_CHARS,
    OUTRO_MOVE_SECONDS,
    OUTRO_TEXT_TO_SECONDS,
    POSTER_CAPTION_LEAD_MS,
    captionForFrame,
    classifyLength,
    endCardLink,
    outroState,
    waveformBars,
    formatClock,
    heartbeat,
    initialsFor,
} from './timeline';
import { shareVideoFilename } from './render';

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

    it('names the download safely', () => {
        expect(shareVideoFilename('@Sam.Studio', 'What’s one tip? / for guests')).toBe(
            'voxpop-samstudio-whats-one-tip-for-guests.mp4',
        );
    });

    it('names a non-default format in the download, and leaves square plain', () => {
        expect(shareVideoFilename('sam', 'One tip', 'square')).toBe('voxpop-sam-one-tip.mp4');
        expect(shareVideoFilename('sam', 'One tip', 'portrait')).toBe('voxpop-sam-one-tip-vertical.mp4');
    });
});

describe('endCardLink', () => {
    it('prints the prompt link without its scheme', () => {
        expect(endCardLink('https://voxpop.audio/@samplestudio/3lbx2kq7zcs2a', 'samplestudio')).toBe(
            'voxpop.audio/@samplestudio/3lbx2kq7zcs2a',
        );
        // Query, fragment and a trailing slash are not part of what we print.
        expect(endCardLink('https://voxpop.audio/@sam/abc/?utm=x#y', 'sam')).toBe('voxpop.audio/@sam/abc');
    });

    it('falls back to the profile form when the prompt link is too long to read', () => {
        const handle = 'alexandra-producer.bsky.social';
        const url = `https://voxpop.audio/@${handle}/3lbx2kq7zcs2a`;
        expect(`voxpop.audio/@${handle}/3lbx2kq7zcs2a`.length).toBeGreaterThan(END_CARD_LINK_MAX_CHARS);
        expect(endCardLink(url, `@${handle}`)).toBe(`voxpop.audio/@${handle}`);
    });

    it('keeps a full link exactly at the limit', () => {
        const path = `/@${'a'.repeat(END_CARD_LINK_MAX_CHARS - 'voxpop.audio/@/x'.length)}/x`;
        const link = endCardLink(`https://voxpop.audio${path}`, 'a');
        expect(link.length).toBe(END_CARD_LINK_MAX_CHARS);
        expect(link.endsWith('/x')).toBe(true);
    });

    it('survives a bad or bare URL', () => {
        expect(endCardLink('not a url', '@sam')).toBe('@sam');
        expect(endCardLink('https://voxpop.audio/', 'sam')).toBe('voxpop.audio/@sam');
    });
});

describe('captionForFrame', () => {
    const segs = [
        { startMs: 400, endMs: 2000, text: 'Hello there.' },
        { startMs: 2000, endMs: 4000, text: 'Second cue.' },
    ];

    it('shows the opening words on the poster frame when speech starts soon', () => {
        expect(captionForFrame(segs, 0)).toBe('Hello there.');
        expect(captionForFrame(segs, 2500)).toBe('Second cue.');
    });

    it('does not pull forward a first cue that starts late', () => {
        const late = [{ startMs: POSTER_CAPTION_LEAD_MS + 1, endMs: 5000, text: 'Late.' }];
        expect(captionForFrame(late, 0)).toBeNull();
        expect(captionForFrame(late, POSTER_CAPTION_LEAD_MS + 10)).toBe('Late.');
        expect(captionForFrame([], 0)).toBeNull();
    });
});

describe('waveformBars', () => {
    it('bins to the loudest frame per bar, normalized to 1', () => {
        const bars = waveformBars([0.1, 0.2, 0.4, 0.1, 0.05, 0.05], 3);
        expect(bars).toEqual([0.5, 1, 0.125]);
    });

    it('handles more bars than frames, silence and bad values', () => {
        expect(waveformBars([1], 3)).toHaveLength(3);
        expect(waveformBars([], 4)).toEqual([0, 0, 0, 0]);
        expect(waveformBars([Number.NaN, 0], 2)).toEqual([0, 0]);
    });
});

describe('outroState', () => {
    it('is the plain audio frame until the audio ends', () => {
        expect(outroState(3, 10)).toEqual({ move: 0, text: 0, audio: 1, since: 0 });
        expect(outroState(10, 10)).toMatchObject({ move: 0, text: 0, audio: 1 });
    });

    it('settles well before the end card ends', () => {
        const s = outroState(10 + OUTRO_TEXT_TO_SECONDS, 10);
        expect(s.move).toBe(1);
        expect(s.text).toBe(1);
        expect(s.audio).toBe(0);
        expect(OUTRO_TEXT_TO_SECONDS).toBeLessThan(SHARE_VIDEO.outroSeconds - 2);
        expect(OUTRO_MOVE_SECONDS).toBeLessThan(OUTRO_TEXT_TO_SECONDS);
    });

    // A flash is a near-full swing in one frame; the eased fades peak at
    // about 0.14 of their range per frame at 30 fps.
    it('moves monotonically with no frame-to-frame jump big enough to read as a flash', () => {
        let prev = outroState(10, 10);
        for (let f = 1; f <= SHARE_VIDEO.outroSeconds * SHARE_VIDEO.fps; f++) {
            const s = outroState(10 + f / SHARE_VIDEO.fps, 10);
            for (const k of ['move', 'text'] as const) {
                expect(s[k]).toBeGreaterThanOrEqual(prev[k]);
                expect(s[k] - prev[k]).toBeLessThan(0.2);
            }
            expect(s.audio).toBeLessThanOrEqual(prev.audio);
            expect(prev.audio - s.audio).toBeLessThan(0.2);
            prev = s;
        }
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

    it('refuses anything past the ceiling, counting the end card', () => {
        const ceilingMs = SHARE_VIDEO_MAX_SECONDS * 1000;
        expect(classifyLength(ceilingMs - SHARE_VIDEO.outroSeconds * 1000).kind).toBe('long');
        expect(classifyLength(ceilingMs).kind).toBe('too-long');
    });

    it('defers when the duration is unknown', () => {
        expect(classifyLength(undefined).kind).toBe('unknown');
    });
});
