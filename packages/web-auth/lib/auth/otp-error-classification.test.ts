// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { ApiError } from '@vox-pop/bff-client/client';
import { classifyOtpError } from './otp-error-classification';
import { describeAuthError } from './auth-error-messages';

/**
 * The bug these lock down: a responder on a public prompt page typed a correct
 * US mobile number, `POST /auth/otp/send` answered 400 `INVALID_CAPTCHA`
 * (Turnstile was unconfigured, and the route failed closed on that), and both
 * adapters collapsed the 400 into `invalid-credential` → "That phone number
 * doesn't look right. Please check it and try again."
 *
 * The server half is fixed in `auth-otp.ts`. This half makes sure that a
 * server-side fault can never again be reported as the user's typo, whatever
 * else goes wrong upstream.
 */
describe('classifyOtpError', () => {
    it('never blames the phone number for an unconfigured captcha', () => {
        const error = classifyOtpError(
            new ApiError(400, 'Captcha verification failed', { code: 'INVALID_CAPTCHA' }),
            'phone',
        );

        expect(error).toEqual({
            code: 'verification-misconfigured',
            cause: '400: Captcha verification failed',
        });
        // The copy the user actually reads is the point of the whole change.
        expect(describeAuthError(error).message).not.toMatch(/phone number/i);
        expect(describeAuthError(error).recovery).toBe('contact-support');
    });

    it('never blames the phone number for a BFF with no SMS provider bound', () => {
        const error = classifyOtpError(
            new ApiError(503, 'SMS verification is temporarily unavailable', {
                code: 'SMS_NOT_CONFIGURED',
            }),
            'phone',
        );

        expect(error.code).toBe('verification-misconfigured');
        expect(describeAuthError(error).message).not.toMatch(/phone number/i);
    });

    it('reports a Twilio dispatch failure generically, not as a bad number', () => {
        // Twilio refuses for carrier reasons as well as ours and the response
        // does not say which, so this is a failure rather than an accusation.
        const error = classifyOtpError(
            new ApiError(400, 'Failed to send SMS verification code', { code: 'SMS_SEND_FAILED' }),
            'phone',
        );

        expect(error.code).toBe('internal-error');
        expect(describeAuthError(error).message).not.toMatch(/phone number/i);
    });

    it('keeps the request id on a generic failure, so the message can show a reference', () => {
        const error = classifyOtpError(
            new ApiError(400, 'Failed to send SMS verification code', {
                code: 'SMS_SEND_FAILED',
                requestId: '485d8795-1035-42f3-9b47-8d04929b91f4',
            }),
            'phone',
        );

        expect(error).toEqual({
            code: 'internal-error',
            cause: '400: Failed to send SMS verification code',
            requestId: '485d8795-1035-42f3-9b47-8d04929b91f4',
        });
        expect(describeAuthError(error).message).toBe('Something went wrong. Please try again. (Ref 485d8795)');
    });

    // The BFF reads Twilio's error code and answers with one of these instead
    // of a blanket SMS_SEND_FAILED (apps/vox-pop-api/src/lib/twilio-verify-errors.ts).
    it('blames the number only when Twilio rejected it as a number', () => {
        expect(
            classifyOtpError(new ApiError(400, 'x', { code: 'SMS_INVALID_NUMBER' }), 'phone'),
        ).toEqual({ code: 'invalid-credential', which: 'phone' });
    });

    it('tells a landline apart from a blocked destination', () => {
        const landline = classifyOtpError(new ApiError(400, 'x', { code: 'SMS_LANDLINE' }), 'phone');
        const blocked = classifyOtpError(new ApiError(400, 'x', { code: 'SMS_BLOCKED' }), 'phone');

        expect(landline).toEqual({ code: 'sms-undeliverable', reason: 'landline' });
        expect(blocked).toEqual({ code: 'sms-undeliverable', reason: 'blocked' });
        expect(describeAuthError(landline).message).toMatch(/can’t receive texts/);
        expect(describeAuthError(blocked).message).toMatch(/can’t send a code to that number/);
    });

    it("classifies Twilio's own send limit as rate-limited", () => {
        expect(
            classifyOtpError(new ApiError(429, 'x', { code: 'TOO_MANY_REQUESTS' }), 'phone').code,
        ).toBe('rate-limited');
    });

    it('still blames the number when the server actually rejected it', () => {
        // A Zod rejection carries no `error.code` — the number did not parse.
        expect(classifyOtpError(new ApiError(400, 'Must be a valid E.164 phone number'), 'phone')).toEqual({
            code: 'invalid-credential',
            which: 'phone',
        });
    });

    it('classifies a wrong code by its code, not by which call was made', () => {
        expect(classifyOtpError(new ApiError(400, 'Invalid or expired verification code', {
            code: 'INVALID_OTP',
        }), 'phone')).toEqual({ code: 'invalid-credential', which: 'code' });
    });

    it('classifies a 429 as rate-limited', () => {
        expect(classifyOtpError(new ApiError(429, 'Too many SMS attempts'), 'phone')).toEqual({
            code: 'rate-limited',
        });
    });

    it('classifies a number already bound to another account as credential-in-use', () => {
        // The session adapter used to answer this 409 with `invalid-credential`,
        // i.e. "that phone number doesn't look right" for a number that looked
        // right enough to already be on an account.
        const error = classifyOtpError(
            new ApiError(409, 'Phone number already linked', { code: 'PHONE_IN_USE' }),
            'phone',
        );

        expect(error).toEqual({ code: 'credential-in-use' });
        expect(describeAuthError(error).message).toMatch(/already linked/i);
    });

    // The code was right, but the account behind the number may not sign in.
    // These used to fall through to "Something went wrong. Please try again.",
    // which no retry can fix.
    it.each([
        ['account_disabled', 'disabled'],
        ['account_deactivated', 'deactivated'],
    ] as const)('classifies a 403 %s as account-unavailable (%s)', (code, reason) => {
        const error = classifyOtpError(new ApiError(403, 'refused', { code }), 'code');

        expect(error).toEqual({ code: 'account-unavailable', reason });
        expect(describeAuthError(error).recovery).toBe('contact-support');
    });

    it('classifies a network failure as internal-error, not a bad credential', () => {
        const error = classifyOtpError(new TypeError('Failed to fetch'), 'phone');
        expect(error).toEqual({ code: 'internal-error', cause: 'Failed to fetch' });
    });
});
