/**
 * One classifier for every OTP call, shared by the two adapters that make them.
 *
 * `HttpOtpAuthAdapter` (apps/public responders) and `SessionTokenAuthAdapter`
 * (apps/web settings → link a number) post to the SAME three BFF routes, so a
 * failure means the same thing on both surfaces and had no business being
 * classified twice. It was, and the copies had already drifted — only one of
 * them knew what a 409 was.
 *
 * ## Why this reads `ApiError.code` and not just the status
 *
 * The status alone is not enough, and treating it as enough is what produced a
 * production bug that looked like a user error. `POST /auth/otp/send` answers
 * 400 for four unrelated things: a malformed number (Zod), a failed captcha, an
 * upstream Twilio rejection, and — until the fix that accompanies this file —
 * an unconfigured Turnstile secret. Collapsing all of them into
 * `invalid-credential` rendered "That phone number doesn't look right. Please
 * check it and try again." for every one, so a responder whose number was
 * perfectly fine was told to check it, and kept checking it, while the actual
 * fault was ours and server-side.
 *
 * `ApiError` has carried the envelope's `error.code` since `TIER_REQUIRED`
 * needed it (see `packages/bff-client/client.ts`), so the distinction was
 * available all along — the adapters' "the client throws away the error body's
 * code" comment was stale.
 *
 * The rule this encodes: only blame the credential the user typed when the
 * server actually blamed it. Everything else is ours to own in the copy.
 */

import { ApiError } from '@vox-pop/bff-client/client';
import type { AuthError } from '../../ports/auth-port';

/**
 * Machine-readable `error.code`s the OTP routes emit (`auth-otp.ts`). A Zod
 * rejection carries `validation_failed` (or, from older builds, no code), and
 * falls through to the status checks below as "the number as typed did not
 * parse".
 */
const OTP_ERROR_CODES = {
    /** Turnstile challenge failed — never the user's phone number. */
    invalidCaptcha: 'INVALID_CAPTCHA',
    /** Twilio Verify refused or errored on dispatch, for a reason not listed below. */
    smsSendFailed: 'SMS_SEND_FAILED',
    /** Twilio says the destination is not a phone number it can text (400). */
    smsInvalidNumber: 'SMS_INVALID_NUMBER',
    /** A landline: real, but it cannot receive SMS (400). */
    smsLandline: 'SMS_LANDLINE',
    /** Twilio refuses this destination for now: fraud protection, Geo Permissions (400). */
    smsBlocked: 'SMS_BLOCKED',
    /** The BFF has no Twilio credentials bound (503). */
    smsNotConfigured: 'SMS_NOT_CONFIGURED',
    /** Wrong or expired 6-digit code. */
    invalidOtp: 'INVALID_OTP',
    /** The number is already bound to a different account (409). */
    phoneInUse: 'PHONE_IN_USE',
    /** The phone number's country calling code is not enabled for SMS OTP (400). */
    unsupportedCountry: 'UNSUPPORTED_COUNTRY',
    /** An operator disabled the account the number belongs to (403). */
    accountDisabled: 'account_disabled',
    /** Its owner deactivated the account the number belongs to (403). */
    accountDeactivated: 'account_deactivated',
} as const;

/**
 * Map a failed OTP call onto a typed `AuthError`.
 *
 * `which` names the credential the CALLER just submitted — `'phone'` for a
 * send/link dispatch, `'code'` for a verify — and is used only on the branches
 * where the server really did reject that credential.
 */
export function classifyOtpError(error: unknown, which: 'phone' | 'code'): AuthError {
    if (!(error instanceof ApiError)) {
        // Network failure, CORS, JSON parse — not the user's credential.
        return {
            code: 'internal-error',
            cause: error instanceof Error ? error.message : String(error),
        };
    }

    switch (error.code) {
        case OTP_ERROR_CODES.invalidCaptcha:
            // Only sent when the check is switched on, so the visitor's attempt
            // really was refused, and another try runs a new check.
            return { code: 'bot-check-failed' };
        case OTP_ERROR_CODES.smsNotConfigured:
            // A configuration fault on our side. `verification-mis-
            // configured` is the one catalog entry that tells the user the
            // truth ("contact the site owner") instead of sending them back to
            // re-type a number that was never the problem.
            return { code: 'verification-misconfigured', cause: `${error.status}: ${error.message}` };
        case OTP_ERROR_CODES.smsSendFailed:
            // Twilio could not dispatch, for a reason the BFF did not
            // recognise (an outage, a network failure, an unlisted Twilio
            // code). Generic, with the request id so the log line can be found.
            return internalError(error);
        case OTP_ERROR_CODES.smsInvalidNumber:
            // Twilio itself rejected the number, so here the server really did
            // blame what the user typed.
            return { code: 'invalid-credential', which: 'phone' };
        case OTP_ERROR_CODES.smsLandline:
            return { code: 'sms-undeliverable', reason: 'landline' };
        case OTP_ERROR_CODES.smsBlocked:
            return { code: 'sms-undeliverable', reason: 'blocked' };
        case OTP_ERROR_CODES.invalidOtp:
            return { code: 'invalid-credential', which: 'code' };
        case OTP_ERROR_CODES.phoneInUse:
            return { code: 'credential-in-use' };
        case OTP_ERROR_CODES.unsupportedCountry:
            return { code: 'unsupported-country' };
        // The code was right; the account behind the number may not sign in.
        // Before these cases a refused account fell through to the generic
        // "Something went wrong", which invites a retry that never helps.
        case OTP_ERROR_CODES.accountDisabled:
            return { code: 'account-unavailable', reason: 'disabled' };
        case OTP_ERROR_CODES.accountDeactivated:
            return { code: 'account-unavailable', reason: 'deactivated' };
    }

    if (error.status === 429) return { code: 'rate-limited' };
    // A coded 400 is handled above, so an uncoded one is the Zod rejection:
    // the credential really did not parse.
    if (error.status === 400) return { code: 'invalid-credential', which };
    if (error.status === 409) return { code: 'credential-in-use' };
    return internalError(error);
}

function internalError(error: ApiError): AuthError {
    return {
        code: 'internal-error',
        cause: `${error.status}: ${error.message}`,
        ...(error.requestId ? { requestId: error.requestId } : {}),
    };
}
