import { describe, it, expect } from 'vitest';
import { phoneOtpRateLimitKey } from './phone-rate-limit-key.js';

describe('phoneOtpRateLimitKey', () => {
    it('does not contain the phone number', async () => {
        const key = await phoneOtpRateLimitKey('+15551234821');
        expect(key).toMatch(/^ratelimit_phone_otp_[0-9a-f]{32}$/);
        expect(key).not.toContain('5551234821');
        expect(key).not.toContain('4821');
    });

    it('is deterministic, so the limit still counts one number in one bucket', async () => {
        expect(await phoneOtpRateLimitKey('+15551234821')).toBe(await phoneOtpRateLimitKey('+15551234821'));
    });

    it('ignores formatting, so punctuation does not buy a second bucket', async () => {
        expect(await phoneOtpRateLimitKey('+1 (555) 123-4821')).toBe(await phoneOtpRateLimitKey('+15551234821'));
    });

    it('separates different numbers', async () => {
        expect(await phoneOtpRateLimitKey('+15551234821')).not.toBe(await phoneOtpRateLimitKey('+15551234822'));
    });
});
