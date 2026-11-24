import { describe, it, expect } from 'vitest';
import {
    DOT_PLAYBACK_ICON_MAX,
    DOT_PLAYBACK_ICON_MIN,
    playbackIconSize,
    playGlyphOffset,
    clampProgress,
    progressWedgePath,
    ringStrokeMetrics,
    angleToProgress,
} from './dot-geometry';

describe('dot-geometry', () => {
    it('scales playback icon proportionally and clamps between min and max', () => {
        expect(playbackIconSize(160)).toBe(64);
        expect(playbackIconSize(240)).toBe(DOT_PLAYBACK_ICON_MAX);
        expect(playbackIconSize(128)).toBe(51);
        expect(playbackIconSize(60)).toBe(DOT_PLAYBACK_ICON_MIN);
        expect(playbackIconSize(0)).toBe(DOT_PLAYBACK_ICON_MAX);
        expect(playGlyphOffset(64)).toBe(11);
    });

    it('clamps progress ratios including non-finite inputs', () => {
        expect(clampProgress(-0.2)).toBe(0);
        expect(clampProgress(0.5)).toBe(0.5);
        expect(clampProgress(1.5)).toBe(1);
        expect(clampProgress(Number.NaN)).toBe(0);
        expect(clampProgress(Number.POSITIVE_INFINITY)).toBe(0);
    });

    it('builds a clockwise SVG wedge path with correct large-arc flag', () => {
        expect(progressWedgePath(80, 80, 72, 0)).toBeNull();
        expect(progressWedgePath(80, 80, 72, 1)).toBeNull();

        const quarter = progressWedgePath(80, 80, 72, 0.25);
        expect(quarter).toContain('M 80 80 L 80 8 A 72 72 0 0 1 152.00 80.00 Z');

        const threeQuarters = progressWedgePath(80, 80, 72, 0.75);
        expect(threeQuarters).toContain('A 72 72 0 1 1 8.00 80.00 Z');
    });

    it('computes ring stroke circumference and dashOffset', () => {
        const atStart = ringStrokeMetrics(50, 0);
        expect(atStart.circumference).toBeCloseTo(2 * Math.PI * 50);
        expect(atStart.dashOffset).toBeCloseTo(atStart.circumference);

        const halfway = ringStrokeMetrics(50, 0.5);
        expect(halfway.dashOffset).toBeCloseTo(halfway.circumference / 2);

        const complete = ringStrokeMetrics(50, 1);
        expect(complete.dashOffset).toBeCloseTo(0);
    });

    it('maps clock-face coordinates to clockwise [0, 1) progress for rotary scrub', () => {
        expect(angleToProgress(80, 10, 80, 80)).toBeCloseTo(0); // 12 o'clock
        expect(angleToProgress(150, 80, 80, 80)).toBeCloseTo(0.25); // 3 o'clock
        expect(angleToProgress(80, 150, 80, 80)).toBeCloseTo(0.5); // 6 o'clock
        expect(angleToProgress(10, 80, 80, 80)).toBeCloseTo(0.75); // 9 o'clock
    });
});
