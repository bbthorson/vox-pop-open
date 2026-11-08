import { describe, expect, it } from 'vitest';
import {
    HEARTBEAT_CYCLE_MS,
    HEARTBEAT_DUB_OFFSET_MS,
    SHARE_VIDEO,
    SOCIAL_VIDEO_MAX_SECONDS_UNVERIFIED,
    amplitudeFromSamples,
    amplitudeFromWaveform,
    audioFrameCount,
    classifyLength,
    endCardLink,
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
