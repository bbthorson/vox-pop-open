import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { parseRows, sqlDate, sqlNumber } from './sql-rows.js';

/**
 * The adapter tests run on PGlite, which returns `int8` as a number; Neon
 * returns it as a string. Nothing else in the suite sees the Neon encoding, so
 * these pin that both are accepted.
 */
describe('sqlNumber', () => {
    it('accepts the PGlite and the Neon encoding of the same count', () => {
        expect(sqlNumber.parse(3)).toBe(3);
        expect(sqlNumber.parse('3')).toBe(3);
        expect(sqlNumber.parse(3n)).toBe(3);
    });

    it('accepts numeric as a string, which both drivers send', () => {
        expect(sqlNumber.parse('1.5000000000000000')).toBe(1.5);
    });

    it.each([null, undefined, '', 'abc', 'NaN', {}])('rejects %j', (value) => {
        expect(sqlNumber.safeParse(value).success).toBe(false);
    });

    it('stays nullable when the schema says so', () => {
        expect(sqlNumber.nullable().parse(null)).toBeNull();
    });
});

describe('sqlDate', () => {
    it('accepts a Date or an ISO string', () => {
        const d = new Date('2026-10-23T12:00:00Z');
        expect(sqlDate.parse(d)).toEqual(d);
        expect(sqlDate.parse('2026-10-23T12:00:00Z')).toEqual(d);
    });

    it('rejects an unparseable timestamp', () => {
        expect(sqlDate.safeParse('yesterday').success).toBe(false);
    });
});

describe('parseRows', () => {
    it('names the bad column instead of returning undefined three layers up', () => {
        expect(() => parseRows(z.object({ n: sqlNumber }), [{ n: 'x' }])).toThrow(/n/);
    });
});
