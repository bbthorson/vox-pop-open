import { describe, expect, it } from 'vitest';
import { isE164, toE164 } from './phone';

describe('isE164', () => {
    it('accepts well-formed numbers and rejects the rest', () => {
        expect(isE164('+14155550123')).toBe(true);
        expect(isE164('14155550123')).toBe(false);
        expect(isE164('+0415555012')).toBe(false);
        expect(isE164('+1415')).toBe(false);
    });
});

describe('toE164', () => {
    it('keeps a +-prefixed number, stripping formatting', () => {
        expect(toE164('+1 (415) 555-0123')).toBe('+14155550123');
        expect(toE164('+44 20 7946 0958')).toBe('+442079460958');
    });

    it('reads 00 as the international prefix', () => {
        expect(toE164('0044 20 7946 0958')).toBe('+442079460958');
    });

    it('applies the default calling code to national numbers', () => {
        expect(toE164('(415) 555-0123')).toBe('+14155550123');
        expect(toE164('1-415-555-0123')).toBe('+14155550123');
        expect(toE164('020 7946 0958', '44')).toBe('+442079460958');
    });

    it('drops extensions rather than reading them as digits', () => {
        expect(toE164('415-555-0123 ext. 9')).toBe('+14155550123');
        expect(toE164('415-555-0123 x42')).toBe('+14155550123');
    });

    it('refuses what it cannot place', () => {
        expect(toE164('')).toBeNull();
        expect(toE164('call me')).toBeNull();
        expect(toE164('555-0123')).toBeNull();
        expect(toE164('+123')).toBeNull();
    });
});
