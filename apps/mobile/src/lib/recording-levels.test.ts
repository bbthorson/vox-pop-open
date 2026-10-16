import { describe, it, expect } from 'vitest';
import {
    barHeightPercent,
    createLevelBuffer,
    normalizeMeteringDb,
    pushLevel,
    SILENCE_FLOOR_DB,
    WAVEFORM_BAR_COUNT,
} from './recording-levels';

describe('normalizeMeteringDb', () => {
    it('maps full scale to 1 and the floor to 0', () => {
        expect(normalizeMeteringDb(0)).toBe(1);
        expect(normalizeMeteringDb(SILENCE_FLOOR_DB)).toBe(0);
    });

    it('maps the midpoint linearly', () => {
        expect(normalizeMeteringDb(-30)).toBeCloseTo(0.5, 5);
    });

    it('clamps below the floor rather than going negative', () => {
        // -160 dB is expo-audio's quiet extreme; a negative bar height would
        // render as an inverted spike.
        expect(normalizeMeteringDb(-160)).toBe(0);
    });

    it('reads a missing level as silence', () => {
        // Undefined until the first tick after record(), and forever on a
        // recorder built without isMeteringEnabled.
        expect(normalizeMeteringDb(undefined)).toBe(0);
        expect(normalizeMeteringDb(null)).toBe(0);
        expect(normalizeMeteringDb(Number.NaN)).toBe(0);
    });

    it('clamps a positive reading to full instead of inverting it', () => {
        expect(normalizeMeteringDb(12)).toBe(1);
    });
});

describe('pushLevel', () => {
    it('keeps the buffer at a fixed length', () => {
        let levels = createLevelBuffer();
        for (let i = 0; i < WAVEFORM_BAR_COUNT * 3; i++) {
            levels = pushLevel(levels, 0.5);
        }
        expect(levels).toHaveLength(WAVEFORM_BAR_COUNT);
    });

    it('appends the newest level at the right edge', () => {
        const levels = pushLevel(createLevelBuffer(4), 0.9, 4);
        expect(levels).toEqual([0, 0, 0, 0.9]);
    });

    it('drops the oldest level once full', () => {
        const levels = pushLevel([0.1, 0.2, 0.3, 0.4], 0.5, 4);
        expect(levels).toEqual([0.2, 0.3, 0.4, 0.5]);
    });

    it('front-pads a short buffer so the newest bar stays on the right', () => {
        expect(pushLevel([0.7], 0.8, 4)).toEqual([0, 0, 0.7, 0.8]);
    });

    it('does not mutate the input', () => {
        const original = [0.1, 0.2, 0.3, 0.4];
        pushLevel(original, 0.5, 4);
        expect(original).toEqual([0.1, 0.2, 0.3, 0.4]);
    });

    it('clamps out-of-range levels', () => {
        expect(pushLevel([], 4, 1)).toEqual([1]);
        expect(pushLevel([], -4, 1)).toEqual([0]);
        expect(pushLevel([], Number.NaN, 1)).toEqual([0]);
    });
});

describe('barHeightPercent', () => {
    it('floors silence at a visible height', () => {
        expect(barHeightPercent(0)).toBe(8);
    });

    it('reaches full height at full level', () => {
        expect(barHeightPercent(1)).toBe(100);
    });

    it('clamps out-of-range levels', () => {
        expect(barHeightPercent(2)).toBe(100);
        expect(barHeightPercent(-1)).toBe(8);
    });
});
