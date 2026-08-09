/**
 * Retry pacing for a stalled sync pass — pure, so the schedule is a fact rather
 * than whatever the timers happened to do.
 *
 * The app has no connectivity listener: `@react-native-community/netinfo` and
 * `expo-network` are both absent from the dependency tree, and adding a native
 * module to learn something a failed request already told us is a poor trade.
 * So "connectivity regained" is not an event here — it is the first retry that
 * succeeds. That makes the backoff curve the reconnect behaviour, not a
 * fallback for it, which is why it is worth pinning in a test.
 *
 * Doubling from 5s to a 5-minute ceiling: fast enough that a passing tunnel
 * costs one delay, slow enough that a phone left in a dead zone overnight makes
 * a few dozen attempts rather than a few thousand. No jitter — there is one
 * device per account here, so there is no herd to spread.
 */

/** Delay after the first stalled pass. */
export const BACKOFF_BASE_MS = 5_000;

/** Ceiling — a device that has been offline for hours still checks every 5 min. */
export const BACKOFF_CEILING_MS = 5 * 60_000;

/**
 * Delay before retry number `streak` (1-based: `1` is the first retry after the
 * first stall). A streak below 1 is treated as 1 rather than returning 0, so a
 * caller that forgets to increment cannot produce a busy loop.
 */
export function backoffDelayMs(streak: number): number {
    const step = Math.max(1, Math.floor(streak));
    // 2^30 * 5s already overflows past the ceiling; clamp the exponent so a
    // long-lived offline session can't reach Infinity and produce a NaN delay.
    const exponent = Math.min(step - 1, 20);
    return Math.min(BACKOFF_BASE_MS * 2 ** exponent, BACKOFF_CEILING_MS);
}
