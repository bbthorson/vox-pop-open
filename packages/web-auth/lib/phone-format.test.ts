// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { formatPhone, formatPhoneDisplay, toE164US } from './phone-format';

describe('formatPhone', () => {
    it('formats a stored US number for display', () => {
        expect(formatPhone('+15558675309')).toBe('(555) 867-5309');
    });

    it('passes non-US and unparseable input through, and is null-safe', () => {
        expect(formatPhone('+442071234567')).toBe('+442071234567');
        expect(formatPhone('+1555')).toBe('+1555');
        expect(formatPhone(null)).toBe('');
        expect(formatPhone(undefined)).toBe('');
    });
});

describe('formatPhoneDisplay', () => {
    it('masks US digits as they are typed', () => {
        expect(formatPhoneDisplay('', '+1')).toBe('');
        expect(formatPhoneDisplay('55', '+1')).toBe('(55');
        expect(formatPhoneDisplay('5558', '+1')).toBe('(555) 8');
        expect(formatPhoneDisplay('5558675309', '+1')).toBe('(555) 867-5309');
    });

    it('leaves other country codes alone', () => {
        expect(formatPhoneDisplay('2071234567', '+44')).toBe('2071234567');
    });
});

describe('toE164US', () => {
    it('accepts a bare 10-digit number, however it was punctuated', () => {
        expect(toE164US('5558675309')).toBe('+15558675309');
        expect(toE164US('(555) 867-5309')).toBe('+15558675309');
        expect(toE164US(' 555.867.5309 ')).toBe('+15558675309');
    });

    it('does not double the country code on an 11-digit input', () => {
        // The bug this function exists to stop: `+1` prepended to a number that
        // already carries its leading 1.
        expect(toE164US('15558675309')).toBe('+15558675309');
        expect(toE164US('+1 (555) 867-5309')).toBe('+15558675309');
    });

    it('returns null for anything that cannot be a US number', () => {
        expect(toE164US('')).toBeNull();
        expect(toE164US('555867530')).toBeNull();
        expect(toE164US('25558675309')).toBeNull();
        expect(toE164US('+442071234567')).toBeNull();
    });
});
