import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"
import { format } from 'date-fns';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

export function formatDate(date: string | Date | number) {
  return format(new Date(date), 'PP'); // Example format: Jul 22, 2024
}

/**
 * Format a duration in seconds for display.
 *
 * Default: clock-style `M:SS` — e.g. `0:07`, `1:23`, `12:04`. Used by
 * playback widgets where a fixed column looks right.
 *
 * Compact: `"7s"` under a minute, `M:SS` at or above one minute. Used in
 * dense list rows where the under-minute case is the common one and `"0:07"`
 * reads as noisier than `"7s"`.
 *
 * Both modes round to the nearest second *before* splitting into minutes,
 * so `59.6s` renders as `1:00` in both modes (not `0:60`).
 */
export function formatDuration(
  seconds: number,
  opts?: { compact?: boolean }
): string {
  if (!Number.isFinite(seconds) || seconds < 0) {
    return opts?.compact ? '' : '0:00';
  }
  const totalSeconds = Math.round(seconds);
  if (opts?.compact && totalSeconds < 60) {
    return `${totalSeconds}s`;
  }
  const mins = Math.floor(totalSeconds / 60);
  const rem = totalSeconds % 60;
  return `${mins}:${rem.toString().padStart(2, '0')}`;
}
