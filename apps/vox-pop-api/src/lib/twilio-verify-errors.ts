/**
 * Turn a Twilio Verify failure on `POST /auth/otp/send` into an answer the
 * client can act on.
 *
 * Before this, every throw from `verifications.create` became one
 * `SMS_SEND_FAILED`, and the clients render that as "Something went wrong.
 * Please try again." That covers a landline, a number Twilio's fraud
 * protection has blocked, a burned-through send limit and a revoked API key
 * alike. A responder can fix the first, has to wait out the third, and can do
 * nothing about the second or fourth, and the one message told none of them
 * which case they were in. Retrying never fixed any of them. The specific
 * Twilio code only reached our logs.
 *
 * The codes come from Twilio's error dictionary (twilio.com/docs/api/errors),
 * Verify's 602xx/604xx/606xx ranges plus the REST API's account errors. Anything
 * unlisted keeps the old `SMS_SEND_FAILED`, so this only ever makes an answer
 * more specific.
 *
 * Every status here is one `/send` already declares (400, 429, 503), so the
 * route's OpenAPI contract does not move. The `code`s are new values in the
 * envelope's existing `error.code`.
 */

export type OtpSendFailure = {
    status: 400 | 429 | 503;
    /** The envelope's `error.code`. Clients branch on this, not on `message`. */
    code:
        | 'SMS_INVALID_NUMBER'
        | 'SMS_LANDLINE'
        | 'SMS_BLOCKED'
        | 'TOO_MANY_REQUESTS'
        | 'SMS_NOT_CONFIGURED'
        | 'SMS_SEND_FAILED';
    message: string;
    /** Twilio's own error code, for the log line. Absent on a network failure. */
    twilioCode?: number;
};

/** Twilio rejected the destination as a phone number. */
const INVALID_NUMBER = new Set([
    60200, // Verify: invalid parameter. `to` is the only caller-supplied one.
    21211, // REST: invalid 'To' phone number
]);

/** A real number that cannot receive SMS. */
const LANDLINE = new Set([
    60205, // Verify: SMS is not supported by landline phone number
    21614, // REST: 'To' number is not a valid mobile number
]);

/**
 * Twilio refused to deliver to this destination. None of these is something
 * the responder did. All of them clear on Twilio's side (a 12-hour Fraud
 * Guard block, a Geo Permissions change, an account review), so the honest
 * advice is "use the other way in", not "try again".
 */
const BLOCKED = new Set([
    60410, // Fraud Guard: temporary block on the number's prefix
    60412, // Fraudulent Signup Prevention
    60413, // Verify Device Intelligence
    60605, // Verify Geo Permissions block this destination
    60238, // Verification creation blocked by Twilio (account review, sanctions)
]);

/**
 * Twilio's own per-number limits. Ours (3/hour per number, `auth` per IP) are
 * meant to trip first, but Twilio counts across every Verify service on the
 * account, so its limit can still be the one that fires.
 */
const RATE_LIMITED = new Set([
    60203, // Max send attempts reached (5 per verification lifecycle, 10 min)
    60212, // Too many concurrent requests for this phone number
]);

/**
 * Our configuration is wrong. Same answer as having no Twilio config at all:
 * 503 `SMS_NOT_CONFIGURED`, which the clients render as "contact the site
 * owner" instead of a retry that cannot succeed.
 */
const MISCONFIGURED = new Set([
    20003, // Authentication failed: bad Account SID or Auth Token
    20404, // Resource not found: TWILIO_VERIFY_SERVICE_SID names no service
    60217, // Invalid Verify Service configuration
    60223, // Delivery channel (SMS) disabled on the service
    60407, // Authentication token error
]);

/**
 * Read Twilio's numeric error code off whatever `verifications.create` threw.
 * The SDK throws a `RestException` carrying `code`. A network failure throws a
 * plain `Error` without one, and gets `undefined`.
 */
function twilioCodeOf(err: unknown): number | undefined {
    if (typeof err !== 'object' || err === null || !('code' in err)) return undefined;
    const code = err.code;
    return typeof code === 'number' && Number.isInteger(code) ? code : undefined;
}

export function classifyOtpSendFailure(err: unknown): OtpSendFailure {
    const twilioCode = twilioCodeOf(err);
    const failure = (
        status: OtpSendFailure['status'],
        code: OtpSendFailure['code'],
        message: string,
    ): OtpSendFailure => ({ status, code, message, ...(twilioCode !== undefined ? { twilioCode } : {}) });

    if (twilioCode === undefined) {
        return failure(400, 'SMS_SEND_FAILED', 'Failed to send SMS verification code');
    }
    if (INVALID_NUMBER.has(twilioCode)) {
        return failure(400, 'SMS_INVALID_NUMBER', 'This phone number cannot receive a verification code');
    }
    if (LANDLINE.has(twilioCode)) {
        return failure(400, 'SMS_LANDLINE', 'This phone number cannot receive text messages');
    }
    if (BLOCKED.has(twilioCode)) {
        return failure(400, 'SMS_BLOCKED', 'Verification codes cannot be sent to this phone number right now');
    }
    if (RATE_LIMITED.has(twilioCode)) {
        return failure(429, 'TOO_MANY_REQUESTS', 'Too many verification codes sent to this phone number');
    }
    if (MISCONFIGURED.has(twilioCode)) {
        return failure(503, 'SMS_NOT_CONFIGURED', 'SMS verification is temporarily unavailable');
    }
    return failure(400, 'SMS_SEND_FAILED', 'Failed to send SMS verification code');
}
