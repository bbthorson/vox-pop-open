/**
 * Which countries `POST /api/v1/auth/otp/send` will dispatch Twilio Verify SMS to.
 *
 * Mirrors `apps/telephony/src/lib/geo-permissions.ts` (`TELEPHONY_ALLOWED_CALLING_CODES`),
 * applied to the unauthenticated SMS OTP door to block International Revenue Share
 * Fraud (IRSF / SMS pumping) before any billed Twilio Verify call is made.
 *
 * ## Configuration
 *
 * `OTP_ALLOWED_CALLING_CODES` — comma-separated E.164 country calling codes,
 * with or without a leading `+` (e.g. `1` or `1,44`). Defaults to `1` (US / NANP).
 * Deliberately defaults to a narrow allowlist rather than "everywhere".
 */

const DEFAULT_ALLOWED_CALLING_CODES = ['1'];

export function allowedOtpCallingCodes(): string[] {
    const raw = process.env.OTP_ALLOWED_CALLING_CODES;
    if (!raw) return DEFAULT_ALLOWED_CALLING_CODES;
    const codes = raw
        .split(',')
        .map((entry) => entry.trim().replace(/^\+/, ''))
        .filter((entry) => /^\d{1,4}$/.test(entry));
    return codes.length > 0 ? codes : DEFAULT_ALLOWED_CALLING_CODES;
}

/**
 * May we dispatch an OTP SMS to this E.164 phone number?
 *
 * Prefix matching on the E.164 calling code (`+1...` for NANP, `+44...` for UK).
 * Refuses any non-E.164 string.
 */
export function isAllowedOtpDestination(phoneNumber: string | undefined): boolean {
    if (!phoneNumber) return false;
    const trimmed = phoneNumber.trim();
    if (!/^\+[1-9]\d{6,14}$/.test(trimmed)) return false;

    const digits = trimmed.slice(1);
    return allowedOtpCallingCodes().some((code) => digits.startsWith(code));
}
