// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { SHARE_FORMATS, h264CodecFor, h264Level, shareVideoFormat } from './format';
import {
    DOT_MAX_SWELL,
    MARK_TILE,
    balancedWrap,
    computeFrameLayout,
    fitSingleLine,
    fitSize,
    fitTitle,
    formatMetrics,
    splitLink,
} from './layout';

/** A monospace stand-in for canvas `measureText`: each character is `em × size`. */
const mono = (size: number, em = 0.55) => (s: string) => s.length * size * em;

describe('formats', () => {
    it('defaults to the square frame the dialog has always made', () => {
        expect(shareVideoFormat()).toMatchObject({ id: 'square', width: 720, height: 720 });
        expect(shareVideoFormat('portrait')).toMatchObject({ width: 720, height: 1280 });
    });

    it('lists every format once, with what a picker shows', () => {
        expect(new Set(SHARE_FORMATS.map((f) => f.id)).size).toBe(SHARE_FORMATS.length);
        for (const f of SHARE_FORMATS) {
            expect(f.label.length).toBeGreaterThan(0);
            expect(f.hint.length).toBeGreaterThan(0);
            // H.264 codes in 16 px macroblocks; a multiple of 16 avoids padding.
            expect(f.width % 16).toBe(0);
            expect(f.height % 16).toBe(0);
        }
    });

    it('picks the lowest H.264 level that carries the frame', () => {
        expect(h264Level(720, 720, 30, 1_500_000).name).toBe('3.1');
        // 45 × 80 MB = 3,600 MB/frame, 108,000 MB/s: exactly level 3.1's ceiling.
        expect(h264Level(720, 1280, 30, 1_800_000).name).toBe('3.1');
        expect(h264Level(720, 1296, 30, 1_800_000).name).toBe('3.2');
        expect(h264Level(1080, 1920, 30, 5_000_000).name).toBe('4.0');
        expect(h264CodecFor(shareVideoFormat('square'))).toBe('avc1.42001f');
        expect(h264CodecFor(shareVideoFormat('portrait'))).toBe('avc1.42001f');
    });
});

describe('fitTitle', () => {
    it('sets a short question at the largest size', () => {
        const m = formatMetrics('square');
        const fit = fitTitle('Best advice?', m, mono);
        expect(fit.size).toBe(m.titleSizes[0]);
        expect(fit.lines).toEqual(['Best advice?']);
    });

    it('steps a long question down before it ever cuts it', () => {
        const m = formatMetrics('square');
        const title = 'What is the one thing you wish more podcasters talked about on their shows?';
        const fit = fitTitle(title, m, mono);
        expect(fit.size).toBeLessThan(m.titleSizes[0]);
        expect(fit.lines.join(' ')).toBe(title);
        expect(fit.lines.length).toBeLessThanOrEqual(m.titleMaxLines);
    });

    it('clamps an over-long question with an ellipsis at the smallest size', () => {
        for (const id of ['square', 'portrait'] as const) {
            const m = formatMetrics(id);
            const fit = fitTitle('word '.repeat(80), m, mono);
            expect(fit.size).toBe(m.titleSizes[m.titleSizes.length - 1]);
            expect(fit.lines).toHaveLength(m.titleMaxLines);
            expect(fit.lines[m.titleMaxLines - 1].endsWith('…')).toBe(true);
            for (const l of fit.lines) expect(mono(fit.size)(l)).toBeLessThanOrEqual(m.width - 2 * m.side);
        }
    });
});

describe('text helpers', () => {
    it('balances lines without adding one', () => {
        const measure = mono(10, 1);
        // Greedy at 200: "aaaa bbbb cccc dddd" / "ee" — an orphan.
        const text = 'aaaa bbbb cccc dddd ee';
        const lines = balancedWrap(text, 200, measure);
        expect(lines).toHaveLength(2);
        expect(lines.join(' ')).toBe(text);
        expect(Math.max(...lines.map(measure))).toBeLessThanOrEqual(120);
        expect(balancedWrap('short', 200, measure)).toEqual(['short']);
    });

    it('ellipsizes a single line only when it has to', () => {
        const measure = mono(10, 1);
        expect(fitSingleLine('@sam', 100, measure)).toBe('@sam');
        const cut = fitSingleLine('@alexandra-the-producer', 100, measure);
        expect(cut.endsWith('…')).toBe(true);
        expect(measure(cut)).toBeLessThanOrEqual(100);
    });

    it('shrinks text to fit down to a floor', () => {
        expect(fitSize('abcd', 100, 30, 20, (s) => mono(s, 1))).toBe(25);
        expect(fitSize('abcdefghijkl', 100, 30, 20, (s) => mono(s, 1))).toBe(20);
    });

    it('breaks a long link after a path slash, only when allowed', () => {
        const measure = mono(10, 1);
        const link = 'voxpop.audio/@samplestudio/3lbx2kq7zcs2a';
        expect(splitLink(link, 1000, 2, measure)).toEqual([link]);
        expect(splitLink(link, 300, 2, measure)).toEqual(['voxpop.audio/@samplestudio/', '3lbx2kq7zcs2a']);
        expect(splitLink(link, 300, 1, measure)).toBeNull();
        expect(splitLink(link, 50, 2, measure)).toBeNull();
    });
});

describe('computeFrameLayout', () => {
    const cases = SHARE_FORMATS.flatMap((f) => {
        const m = formatMetrics(f);
        return Array.from({ length: m.titleMaxLines }, (_, i) => i + 1).flatMap((lines) =>
            m.titleSizes.flatMap((size) =>
                [true, false].flatMap((captions) =>
                    [1, m.endLinkMaxLines].map((linkLines) => ({ f, m, lines, size, captions, linkLines })),
                ),
            ),
        );
    });

    it('never lets a ripple, the pulsing dot or the end-card dots reach text', () => {
        for (const { m, lines, size, captions, linkLines } of cases) {
            const title = { lines: Array.from({ length: lines }, () => 'x'), size };
            const L = computeFrameLayout(m, title, captions, linkLines);
            const ctx = `${m.width}x${m.height} ${lines}@${size} captions=${captions}`;
            // The stage sits between the title and the foot.
            expect(L.stage.top, ctx).toBeGreaterThan(L.titleBottom);
            expect(L.stage.bottom, ctx).toBeLessThan(L.foot.top);
            // Every ring stays inside the stage...
            expect(L.dot.cy - L.dot.ringMax, ctx).toBeGreaterThanOrEqual(L.stage.top - 1e-9);
            expect(L.dot.cy + L.dot.ringMax, ctx).toBeLessThanOrEqual(L.stage.bottom + 1e-9);
            // ...and so do both dots at their largest pulse.
            expect(L.dot.r * DOT_MAX_SWELL, ctx).toBeLessThanOrEqual(L.dot.ringMax + 1e-9);
            expect(L.end.r * DOT_MAX_SWELL, ctx).toBeLessThanOrEqual(L.dot.ringMax + 1e-9);
            // Ripples have room to travel and read as motion.
            expect(L.dot.ringMax - L.dot.r * DOT_MAX_SWELL, ctx).toBeGreaterThan(20);
            // The end-card pair stays inside the text column.
            expect(L.end.listenCx - L.end.r, ctx).toBeGreaterThanOrEqual(m.side - 1e-9);
            expect(L.end.replyCx + L.end.r, ctx).toBeLessThanOrEqual(m.width - m.side + 1e-9);
            expect(L.end.replyCx - L.end.listenCx, ctx).toBeGreaterThan(2 * L.end.r);
        }
    });

    it('keeps every text line inside the foot and the frame', () => {
        for (const { m, lines, size, captions, linkLines } of cases) {
            const L = computeFrameLayout(m, { lines: Array.from({ length: lines }, () => 'x'), size }, captions, linkLines);
            expect(L.foot.bottom).toBeLessThanOrEqual(m.height);
            expect(L.end.headingBaseline - m.endHeadingSize * 0.8).toBeGreaterThanOrEqual(L.foot.top);
            const lastLink = L.end.linkBaseline + (linkLines - 1) * L.end.linkLine;
            expect(lastLink + m.endLinkSize * 0.25).toBeLessThanOrEqual(L.end.markTop + 1e-9);
            // The sign-off lockup sits under the link, inside the foot.
            expect(L.end.markTop + m.markSize * MARK_TILE).toBeLessThanOrEqual(L.foot.bottom + 1e-9);
            if (captions) {
                expect(L.captionBaselines).toHaveLength(m.captionMaxLines);
                const last = L.captionBaselines[L.captionBaselines.length - 1];
                expect(last + m.captionSize * 0.25).toBeLessThanOrEqual(L.foot.bottom + 1e-9);
            }
            expect(L.titleBaselines).toHaveLength(lines);
        }
    });

    it('gives a short title a bigger stage, and a missing transcript a bigger stage still', () => {
        for (const f of SHARE_FORMATS) {
            const m = formatMetrics(f);
            const one = computeFrameLayout(m, { lines: ['x'], size: m.titleSizes[0] }, true);
            const three = computeFrameLayout(m, { lines: ['x', 'x', 'x'], size: m.titleSizes[2] }, true);
            const bare = computeFrameLayout(m, { lines: ['x', 'x', 'x'], size: m.titleSizes[2] }, false);
            expect(one.dot.ringMax).toBeGreaterThan(three.dot.ringMax);
            expect(bare.dot.ringMax).toBeGreaterThanOrEqual(three.dot.ringMax);
        }
    });

    it('keeps portrait text out of the bands vertical apps cover', () => {
        const m = formatMetrics('portrait');
        const L = computeFrameLayout(m, { lines: ['x'], size: m.titleSizes[0] }, true);
        expect(L.headerBaseline - m.handleSize).toBeGreaterThanOrEqual(m.height * 0.1);
        expect(L.foot.bottom).toBeLessThanOrEqual(m.height * 0.84);
    });
});
