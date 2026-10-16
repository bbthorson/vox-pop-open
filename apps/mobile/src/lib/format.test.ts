import { describe, it, expect } from 'vitest';
import { formatDuration, sanitizeHandle } from './format';

/**
 * TODO(phase-3): `formatDuration` here takes MILLISECONDS, while
 * `packages/ui`'s function of the same name takes SECONDS. `ReplyView.duration`
 * is seconds and `inbox_cache.duration_ms` is ms, so once the replies inbox
 * lands both units are in scope at once under one name — a 1000x error that
 * still renders a plausible-looking timestamp. The plan renames this one to
 * `formatDurationMs` and adds a seconds-taking `formatDuration` matching the
 * packages/ui signature. These tests pin the current ms behaviour until then;
 * the rename should carry them over rather than delete them.
 */
describe('formatDuration (milliseconds)', () => {
    it('formats whole minutes and seconds as M:SS', () => {
        expect(formatDuration(0)).toBe('0:00');
        expect(formatDuration(1_000)).toBe('0:01');
        expect(formatDuration(59_000)).toBe('0:59');
        expect(formatDuration(60_000)).toBe('1:00');
        expect(formatDuration(91_000)).toBe('1:31');
        expect(formatDuration(600_000)).toBe('10:00');
    });

    it('zero-pads seconds but not minutes', () => {
        // Matches how durations read next to a title in a list row: "1:05",
        // never "01:05".
        expect(formatDuration(65_000)).toBe('1:05');
    });

    it('truncates sub-second remainders rather than rounding up', () => {
        // A 1999ms clip is "0:01". Rounding up would let a player show 0:02 of a
        // clip that ends at 0:01 and never reaches it.
        expect(formatDuration(1_999)).toBe('0:01');
        expect(formatDuration(59_999)).toBe('0:59');
    });

    it('does not roll over past an hour', () => {
        // Known limitation, pinned deliberately: 90 minutes reads "90:00", not
        // "1:30:00". Every audio clip in the product is minutes long, so the
        // hours case is not worth the branch — but it should not surprise anyone.
        expect(formatDuration(3_600_000)).toBe('60:00');
        expect(formatDuration(5_400_000)).toBe('90:00');
    });

    it('degrades to 0:00 on junk input instead of rendering NaN', () => {
        // `duration_ms` comes off a SQLite row and can be null on a partially
        // synced record. "NaN:NaN" in a list row is worse than "0:00".
        expect(formatDuration(-1)).toBe('0:00');
        expect(formatDuration(Number.NaN)).toBe('0:00');
        expect(formatDuration(Number.POSITIVE_INFINITY)).toBe('0:00');
        expect(formatDuration(undefined as unknown as number)).toBe('0:00');
    });
});

describe('sanitizeHandle', () => {
    it('lowercases', () => {
        expect(sanitizeHandle('JaneDoe')).toBe('janedoe');
    });

    it('keeps letters, digits and underscores', () => {
        expect(sanitizeHandle('jane_doe_99')).toBe('jane_doe_99');
    });

    it('strips everything else, including the characters people actually type', () => {
        expect(sanitizeHandle('@jane.doe')).toBe('janedoe');
        expect(sanitizeHandle('jane doe')).toBe('janedoe');
        expect(sanitizeHandle('jane-doe!')).toBe('janedoe');
        expect(sanitizeHandle('jane.bsky.social')).toBe('janebskysocial');
    });

    it('returns an empty string when nothing survives', () => {
        expect(sanitizeHandle('')).toBe('');
        expect(sanitizeHandle('!!!')).toBe('');
    });
});
