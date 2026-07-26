import { describe, it, expect } from 'vitest';
import { HandleValueSchema, isValidHandle, RESERVED_HANDLES } from './handle-validation.js';

/**
 * The single handle rule, shared by `POST /users/me/handle` (rejects caller
 * input) and `system/atproto/signin` (filters derived candidates). These tests
 * pin the rule itself; the route tests pin that each path actually calls it.
 */

describe('HandleValueSchema', () => {
    it('accepts a normal handle and lowercases it', () => {
        expect(HandleValueSchema.parse('brad')).toBe('brad');
        expect(HandleValueSchema.parse('BRAD')).toBe('brad');
        expect(HandleValueSchema.parse('brad_2')).toBe('brad_2');
    });

    it.each([...RESERVED_HANDLES])('rejects the reserved handle %s', (reserved) => {
        expect(HandleValueSchema.safeParse(reserved).success).toBe(false);
    });

    it.each([
        ['too short', 'ab'],
        ['too long', 'a'.repeat(21)],
        ['a hyphen', 'brad-thorson'],
        ['a dot', 'brad.bsky'],
        ['empty', ''],
    ])('rejects %s', (_label, candidate) => {
        expect(HandleValueSchema.safeParse(candidate).success).toBe(false);
    });
});

describe('isValidHandle', () => {
    it('is the predicate form of the same rule', () => {
        expect(isValidHandle('brad')).toBe(true);
        expect(isValidHandle('handle')).toBe(false);
        expect(isValidHandle('ab')).toBe(false);
    });

    // Documents why the atproto derive path was able to look correct: of the
    // five reserved names only three survive `deriveHandle` unchanged. `me` is
    // padded to `me0` (sub-3-char) and `switch-org`'s hyphen is sanitized to
    // `switch_org`, so neither was ever reachable there — but both are still
    // reserved at the front door, and the shared rule covers all five.
    it.each(['handle', 'handles', 'badges'])(
        'blocks %s, which the atproto derive path could produce verbatim',
        (reachable) => {
            expect(isValidHandle(reachable)).toBe(false);
        },
    );
});
