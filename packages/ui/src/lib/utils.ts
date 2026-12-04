import { clsx, type ClassValue } from "clsx"
import { extendTailwindMerge } from "tailwind-merge"
import { FONT_SIZE_NAMES } from "@vox-pop/design-tokens/font-sizes"
import { format } from 'date-fns';

/**
 * `twMerge` taught the preset's added font sizes (`text-display`, `text-2xs`,
 * …). Plain `twMerge` reads an unknown `text-*` as a colour, so
 * `text-display text-ink-strong` would lose one of the two. The names come
 * from `@vox-pop/design-tokens/font-sizes`; see its header.
 */
const twMerge = extendTailwindMerge({ extend: { theme: { text: [...FONT_SIZE_NAMES] } } })

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

export function formatDate(date: string | Date | number) {
  return format(new Date(date), 'PP'); // Example format: Jul 22, 2024
}

/**
 * Format a duration in seconds for display.
 *
 * Modes (combine as needed):
 *
 * - **Default**: clock-style `M:SS` — e.g. `0:07`, `1:23`, `12:04`. Rounds
 *   to the nearest second before splitting, so `59.6s` reads as `1:00`
 *   (not `0:60`). Right for measured, known-complete durations (reply
 *   length, prompt length).
 *
 * - **`compact: true`**: `"7s"` under a minute, `M:SS` at or above one
 *   minute. Used in dense list rows where `"0:07"` reads as noisier
 *   than `"7s"`.
 *
 * - **`floor: true`**: use `Math.floor` instead of `Math.round`. Right
 *   for live timers — playback position, recording duration — where
 *   the display must never lead the actual audio. Suppresses the
 *   round-up that would otherwise cause a live `0:58.9` to jump to
 *   `0:59` before the audio has reached 59s.
 *
 * - **`padMinutes: true`**: zero-pad the minutes to two digits
 *   (`01:07` instead of `1:07`). Right for fixed-width displays like
 *   a recording-timer readout where the layout should not shift as
 *   the user crosses the 10-minute boundary. No effect at 10+ minutes.
 *
 * Invalid input (`NaN`, `Infinity`, negatives) returns `'0:00'` by default,
 * or `''` in compact mode.
 */
export function formatDuration(
  seconds: number,
  opts?: { compact?: boolean; floor?: boolean; padMinutes?: boolean }
): string {
  if (!Number.isFinite(seconds) || seconds < 0) {
    return opts?.compact ? '' : '0:00';
  }
  const totalSeconds = opts?.floor ? Math.floor(seconds) : Math.round(seconds);
  if (opts?.compact && totalSeconds < 60) {
    return `${totalSeconds}s`;
  }
  const mins = Math.floor(totalSeconds / 60);
  const rem = totalSeconds % 60;
  const minsStr = opts?.padMinutes ? mins.toString().padStart(2, '0') : mins.toString();
  return `${minsStr}:${rem.toString().padStart(2, '0')}`;
}
