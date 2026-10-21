/**
 * Input-level maths for the live recording waveform.
 *
 * Kept out of the component so the normalisation is testable — vitest here is
 * pure-modules-only (see `vitest.config.ts`), and a level curve that silently
 * flattens is exactly the kind of thing that goes unnoticed in a visual review.
 *
 * The deleted expo-av recorder used the same `-60 dB` floor; that number is
 * carried over rather than re-derived. It is a speech floor, not a silence
 * floor: room tone sits around -50 dB, so a lower floor would leave every bar
 * visibly twitching when nobody is talking.
 */

/** Levels quieter than this read as silence. dBFS, so it is negative. */
export const SILENCE_FLOOR_DB = -60;

/** How many bars the waveform keeps. One bar per poll tick. */
export const WAVEFORM_BAR_COUNT = 40;

/**
 * Map a metering reading to `0..1`.
 *
 * `expo-audio` reports `RecorderState.metering` in dBFS — negative, with 0 as
 * full scale. It is `undefined` until the first tick after `record()`, and on a
 * recorder created without `isMeteringEnabled` it stays undefined forever; both
 * cases read as silence rather than as an error, because a missing level should
 * flatten the waveform, not break the screen.
 *
 * A positive reading is not something the platform should produce. It is clamped
 * to full rather than trusted, on the theory that a recorder reporting linear
 * amplitude instead of dB is better shown as loud than as inverted.
 */
export function normalizeMeteringDb(db: number | undefined | null): number {
    if (db == null || !Number.isFinite(db)) return 0;
    if (db >= 0) return 1;
    if (db <= SILENCE_FLOOR_DB) return 0;
    return (db - SILENCE_FLOOR_DB) / -SILENCE_FLOOR_DB;
}

/** A silent buffer — what the waveform renders before recording starts. */
export function createLevelBuffer(barCount: number = WAVEFORM_BAR_COUNT): number[] {
    return Array.from({ length: barCount }, () => 0);
}

/**
 * Append one level, dropping the oldest.
 *
 * Returns a NEW array: this feeds React state, and mutating in place would
 * leave the waveform frozen on its first frame.
 *
 * The buffer is resized on the fly if `barCount` changes, so a rotation that
 * re-measures the waveform does not have to reset the history.
 */
export function pushLevel(
    levels: readonly number[],
    level: number,
    barCount: number = WAVEFORM_BAR_COUNT,
): number[] {
    const clamped = Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : 0;
    const next = [...levels, clamped];
    if (next.length <= barCount) {
        // Pad the FRONT so the newest bar stays on the right edge while the
        // buffer fills. Padding the back would grow the waveform rightwards
        // from nothing, which reads as a progress bar rather than a level meter.
        return [...createLevelBuffer(barCount - next.length), ...next];
    }
    return next.slice(next.length - barCount);
}

/**
 * The rendered height of a bar, as a percentage of the waveform's height.
 *
 * Floored at 8% so silence is a visible flat line rather than an empty box —
 * a waveform that disappears reads as "the mic is broken".
 */
export function barHeightPercent(level: number, minPercent = 8): number {
    const clamped = Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : 0;
    return minPercent + clamped * (100 - minPercent);
}
