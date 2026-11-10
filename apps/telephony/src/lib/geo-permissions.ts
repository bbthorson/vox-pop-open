import { maskPhoneNumber } from 'shared/utils/phone-mask';
import { logger } from './logger.js';

/**
 * Which countries Vox Pop will place a call or send an SMS to.
 *
 * ## The fraud this exists for
 *
 * Two routes in this service send traffic to a number somebody else chose:
 * `POST /users/me/call-forwarding/verify` places an outbound PSTN call to the
 * number in the setup form, and the IVR sends an invite SMS to whoever just
 * called in. Both were unrestricted by destination.
 *
 * That is the standard shape of international revenue-share fraud (IRSF): the
 * attacker controls a premium-rate range in a high-tariff country, points our
 * outbound leg at it, and takes a cut of every minute or message we are billed
 * for. It does not need a bug — the feature working exactly as designed is the
 * exploit, which is why the defence is a destination allowlist rather than
 * input validation.
 *
 * ## Two layers, and this is the second
 *
 * **Twilio Geo Permissions is the first and the one that actually holds.** It
 * is an account-level setting (Console → Voice/Messaging → Geo Permissions)
 * that refuses the call at the carrier, so it covers every path out of the
 * account including ones this code does not know about. Enable only the
 * countries you serve. `docs/telephony-ops.md` has the checklist.
 *
 * This module is the in-process half: it fails the request *before* the Twilio
 * API call, so an attempt costs nothing, shows up in our logs with the number
 * that was tried, and is visible to the user as a clear refusal rather than a
 * Twilio error code. Neither layer replaces the other — the console setting is
 * the backstop for code paths added later, and this is the one that explains
 * itself.
 *
 * ## Configuration
 *
 * `TELEPHONY_ALLOWED_CALLING_CODES` — comma-separated E.164 country calling
 * codes, with or without the `+` (e.g. `1,44`). Defaults to `1` (NANP:
 * US/Canada/Caribbean), which is where the product operates today.
 *
 * **Deliberately defaults to a value rather than to "allow everything".** An
 * unset env var on a service that spends money per destination should not mean
 * "any destination on earth"; the cost of being wrong in that direction is
 * unbounded, and the cost of being wrong in this one is a support ticket.
 */
const DEFAULT_ALLOWED_CALLING_CODES = ['1'];

export function allowedCallingCodes(): string[] {
    const raw = process.env.TELEPHONY_ALLOWED_CALLING_CODES;
    if (!raw) return DEFAULT_ALLOWED_CALLING_CODES;
    const codes = raw
        .split(',')
        .map((entry) => entry.trim().replace(/^\+/, ''))
        .filter((entry) => /^\d{1,4}$/.test(entry));
    return codes.length > 0 ? codes : DEFAULT_ALLOWED_CALLING_CODES;
}

/**
 * May we send voice or SMS traffic to this number?
 *
 * Prefix matching on the calling code, which is what E.164 gives us without a
 * phone-number library: `+1…` is NANP, `+44…` is the UK. It is deliberately
 * coarse — the goal is to keep traffic inside the regions we serve, not to
 * resolve a number to a carrier.
 *
 * A number that is not E.164 is refused. Every caller here has already
 * validated the shape, so reaching this with something else means an unchecked
 * path exists, and the safe answer to "I cannot tell where this goes" is no.
 */
export function isAllowedDestination(phoneNumber: string | undefined): boolean {
    if (!phoneNumber) return false;
    const trimmed = phoneNumber.trim();
    if (!/^\+[1-9]\d{6,14}$/.test(trimmed)) return false;

    const digits = trimmed.slice(1);
    return allowedCallingCodes().some((code) => digits.startsWith(code));
}

/**
 * A refused destination, as it may appear in a log line: the leading digits
 * that say which region was tried (what an operator reading an IRSF probe
 * needs) and the masked tail, never the whole number.
 */
export function destinationForLog(phoneNumber: string | undefined): { callingPrefix: string; phoneNumber: string } {
    const trimmed = (phoneNumber ?? '').trim();
    return {
        callingPrefix: /^\+\d{3}/.test(trimmed) ? trimmed.slice(0, 4) : '',
        phoneNumber: maskPhoneNumber(trimmed),
    };
}

/**
 * Refuse and log, or allow. Wraps the check so the two call sites log the same
 * shape — an IRSF probe is only useful to an operator if the destination that
 * was tried is in the line.
 */
export function assertAllowedDestination(phoneNumber: string, context: string): void {
    if (isAllowedDestination(phoneNumber)) return;
    logger.warn(
        { ...destinationForLog(phoneNumber), context, allowed: allowedCallingCodes() },
        '[geo] refusing traffic to a destination outside the allowed calling codes',
    );
    throw new GeoPermissionError(phoneNumber);
}

/** Thrown when a destination is outside the allowlist. */
export class GeoPermissionError extends Error {
    constructor(readonly phoneNumber: string) {
        super('That phone number is in a country Vox Pop does not currently support');
        this.name = 'GeoPermissionError';
    }
}
