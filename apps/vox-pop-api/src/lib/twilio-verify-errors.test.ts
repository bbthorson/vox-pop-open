import { describe, it, expect } from 'vitest';
import { classifyOtpSendFailure } from './twilio-verify-errors.js';

/** The shape the Twilio SDK throws: a `RestException` with a numeric `code`. */
function restException(code: number, status = 400): Error & { code: number; status: number } {
    return Object.assign(new Error(`Twilio error ${code}`), { code, status });
}

describe('classifyOtpSendFailure', () => {
    it.each([
        [60200, 400, 'SMS_INVALID_NUMBER'],
        [21211, 400, 'SMS_INVALID_NUMBER'],
        [60205, 400, 'SMS_LANDLINE'],
        [21614, 400, 'SMS_LANDLINE'],
        [60410, 400, 'SMS_BLOCKED'],
        [60412, 400, 'SMS_BLOCKED'],
        [60413, 400, 'SMS_BLOCKED'],
        [60605, 400, 'SMS_BLOCKED'],
        [60238, 400, 'SMS_BLOCKED'],
        [60203, 429, 'TOO_MANY_REQUESTS'],
        [60212, 429, 'TOO_MANY_REQUESTS'],
        [20003, 503, 'SMS_NOT_CONFIGURED'],
        [20404, 503, 'SMS_NOT_CONFIGURED'],
        [60217, 503, 'SMS_NOT_CONFIGURED'],
        [60223, 503, 'SMS_NOT_CONFIGURED'],
        [60407, 503, 'SMS_NOT_CONFIGURED'],
    ])('maps Twilio %i to %i %s', (twilioCode, status, code) => {
        const failure = classifyOtpSendFailure(restException(twilioCode));
        expect(failure).toMatchObject({ status, code, twilioCode });
    });

    it('keeps SMS_SEND_FAILED for a Twilio code it does not know', () => {
        expect(classifyOtpSendFailure(restException(60401, 500))).toMatchObject({
            status: 400,
            code: 'SMS_SEND_FAILED',
            twilioCode: 60401,
        });
    });

    it('keeps SMS_SEND_FAILED for a network failure, which carries no code', () => {
        const failure = classifyOtpSendFailure(new Error('Network connection failed'));
        expect(failure).toMatchObject({ status: 400, code: 'SMS_SEND_FAILED' });
        expect(failure).not.toHaveProperty('twilioCode');
    });

    it('ignores a non-numeric code rather than trusting it', () => {
        // Node's network errors carry string codes (`ECONNRESET`); those are not Twilio's.
        const err = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
        expect(classifyOtpSendFailure(err)).toMatchObject({ code: 'SMS_SEND_FAILED' });
        expect(classifyOtpSendFailure(err)).not.toHaveProperty('twilioCode');
    });

    it('survives a thrown non-object', () => {
        expect(classifyOtpSendFailure('boom')).toMatchObject({ code: 'SMS_SEND_FAILED' });
        expect(classifyOtpSendFailure(null)).toMatchObject({ code: 'SMS_SEND_FAILED' });
    });
});
