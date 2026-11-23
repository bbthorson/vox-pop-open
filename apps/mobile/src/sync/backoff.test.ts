import { describe, it, expect } from 'vitest';
import { BACKOFF_BASE_MS, BACKOFF_CEILING_MS, backoffDelayMs } from './backoff';

describe('backoffDelayMs', () => {
    it('doubles from BACKOFF_BASE_MS on each retry and caps at BACKOFF_CEILING_MS', () => {
        expect(backoffDelayMs(1)).toBe(BACKOFF_BASE_MS);
        expect(backoffDelayMs(2)).toBe(BACKOFF_BASE_MS * 2);
        expect(backoffDelayMs(3)).toBe(BACKOFF_BASE_MS * 4);
        expect(backoffDelayMs(4)).toBe(BACKOFF_BASE_MS * 8);
        expect(backoffDelayMs(7)).toBe(BACKOFF_CEILING_MS);
    });

    it('clamps streaks below 1 to the base delay and avoids overflow on very large streaks', () => {
        expect(backoffDelayMs(0)).toBe(BACKOFF_BASE_MS);
        expect(backoffDelayMs(-5)).toBe(BACKOFF_BASE_MS);
        expect(backoffDelayMs(10_000)).toBe(BACKOFF_CEILING_MS);
        expect(Number.isFinite(backoffDelayMs(1_000_000))).toBe(true);
    });
});
