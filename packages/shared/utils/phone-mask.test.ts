import { describe, it, expect } from 'vitest';
import { maskPhoneNumber, phoneCallerLabel, phoneLastFour } from './phone-mask';

describe('phone masking', () => {
    it('keeps only the last four digits', () => {
        expect(phoneLastFour('+15551234821')).toBe('4821');
        expect(maskPhoneNumber('+15551234821')).toBe('···4821');
        expect(phoneCallerLabel('+15551234821')).toBe('Caller ···4821');
    });

    it('returns empty for a missing or too-short number so callers can fall through', () => {
        for (const input of [undefined, null, '', '+12']) {
            expect(phoneLastFour(input)).toBe('');
            expect(maskPhoneNumber(input)).toBe('');
            expect(phoneCallerLabel(input)).toBe('');
        }
    });
});
