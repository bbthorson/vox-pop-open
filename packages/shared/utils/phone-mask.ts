/**
 * Masked renderings of a replier's phone number.
 *
 * A caller-ID voicemail or a phone-OTP reply hands the prompt owner the
 * replier's full number (`composed-reply-view.ts` gates it to the owner). The
 * owner has a legitimate need for it — calling a guest back — but it should not
 * be the thing painted on every row of the inbox, travel inside downloaded
 * audio filenames, or land in logs. These helpers are the one place that
 * decides what a number looks like when it is shown without being revealed.
 *
 * The last four digits are kept: they are what tells two phone repliers on one
 * prompt apart, and they are what a creator recognises when a regular calls in.
 */

/** Last four digits of a number, or `''` when there aren't four to show. */
export function phoneLastFour(phone: string | null | undefined): string {
    const digits = (phone ?? '').replace(/\D/g, '');
    return digits.length >= 4 ? digits.slice(-4) : '';
}

/**
 * `+15551234821` → `···4821`. Returns `''` for a missing or too-short number,
 * so callers can fall through to their own placeholder.
 */
export function maskPhoneNumber(phone: string | null | undefined): string {
    const lastFour = phoneLastFour(phone);
    return lastFour ? `···${lastFour}` : '';
}

/**
 * The name a phone replier with no handle goes by: `Caller ···4821`.
 * Returns `''` when there is no usable number.
 */
export function phoneCallerLabel(phone: string | null | undefined): string {
    const masked = maskPhoneNumber(phone);
    return masked ? `Caller ${masked}` : '';
}
