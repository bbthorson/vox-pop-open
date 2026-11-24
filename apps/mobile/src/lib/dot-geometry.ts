/**
 * Pure geometry for the mobile AudioDot (`src/components/AudioDot.tsx`).
 *
 * Mirrors `packages/brand-ui/src/dot-metrics.ts` (which lives in the DOM-only
 * `brand-ui` package and is banned from mobile's import graph), plus the SVG
 * progress-sweep math and rotary angle helper so future rotary scrub can attach
 * without rewriting the Dot.
 */

/** Default diameter (pt) on detail panels — matches web's `DOT_SIZE.panel` (160px). */
export const DOT_PANEL_SIZE = 160;

/** Compact diameter (pt) for inline cards and recording review previews. */
export const DOT_COMPACT_SIZE = 128;

export const DOT_PLAYBACK_ICON_MAX = 64;
export const DOT_PLAYBACK_ICON_MIN = 40;
const PLAYBACK_ICON_RATIO = 0.4;

/** Proportional Play/Pause glyph size for a dot of `dotSize` pt. */
export function playbackIconSize(dotSize: number): number {
    if (dotSize <= 0) return DOT_PLAYBACK_ICON_MAX;
    return Math.round(
        Math.min(DOT_PLAYBACK_ICON_MAX, Math.max(DOT_PLAYBACK_ICON_MIN, dotSize * PLAYBACK_ICON_RATIO)),
    );
}

/** Optical right-shift (pt) that centers Lucide's Play triangle visually. */
export function playGlyphOffset(iconSize: number): number {
    return Math.round(iconSize / 6);
}

/** Clamp a playback ratio into `[0, 1]`. Non-finite values collapse to `0`. */
export function clampProgress(value: number): number {
    if (!Number.isFinite(value)) return 0;
    return Math.max(0, Math.min(1, value));
}

/**
 * SVG path for a clockwise circular sector starting at 12 o'clock, matching
 * web `ListenDot`'s clockwise `conic-gradient` fill.
 *
 * Returns `null` at `0` (nothing to paint). At `>= 0.9999`, callers should
 * render a full `<Circle>` instead because an SVG arc whose start and end
 * points coincide collapses to zero length.
 */
export function progressWedgePath(cx: number, cy: number, radius: number, rawProgress: number): string | null {
    const progress = clampProgress(rawProgress);
    if (progress <= 0 || radius <= 0) return null;
    if (progress >= 0.9999) return null;

    const angleRad = progress * Math.PI * 2 - Math.PI / 2;
    const startX = cx;
    const startY = cy - radius;
    const endX = cx + radius * Math.cos(angleRad);
    const endY = cy + radius * Math.sin(angleRad);
    const largeArcFlag = progress > 0.5 ? 1 : 0;

    return [
        `M ${cx} ${cy}`,
        `L ${startX} ${startY}`,
        `A ${radius} ${radius} 0 ${largeArcFlag} 1 ${endX.toFixed(2)} ${endY.toFixed(2)}`,
        'Z',
    ].join(' ');
}

/**
 * Stroke-dasharray offset for a circular progress ring of `radius` starting at
 * 12 o'clock (when the `<Circle>` is rotated `-90deg`).
 */
export function ringStrokeMetrics(radius: number, rawProgress: number): {
    circumference: number;
    dashOffset: number;
} {
    const circumference = 2 * Math.PI * Math.max(0, radius);
    const progress = clampProgress(rawProgress);
    return {
        circumference,
        dashOffset: circumference * (1 - progress),
    };
}

/**
 * Convert a touch point `(x, y)` relative to the dot's center `(cx, cy)` into
 * a clockwise `[0, 1)` progress ratio starting at 12 o'clock.
 *
 * Seam for the deferred rotary scrub pad (`docs/tech-debt.md` § Dot playback).
 */
export function angleToProgress(x: number, y: number, cx: number, cy: number): number {
    const rad = Math.atan2(y - cy, x - cx) + Math.PI / 2;
    const normalized = (rad + Math.PI * 2) % (Math.PI * 2);
    return normalized / (Math.PI * 2);
}
