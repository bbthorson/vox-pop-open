/**
 * The store key for the per-phone-number OTP limit.
 *
 * The number is hashed because the key is not private to the store: the
 * rate-limit middleware logs it on every exceeded or contended check, and a key
 * of `ratelimit_phone_otp_<digits>` wrote the full number of anyone who hit the
 * limit into the logs.
 *
 * Deterministic and unsalted on purpose, since the same number has to land in
 * the same bucket on every isolate. That makes this log hygiene rather than
 * secrecy: phone numbers are a small space, so anyone holding the key and
 * willing to enumerate can recover the number. It keeps numbers out of casual
 * view, and out of anything that indexes logs by content.
 *
 * Only the digits are hashed, so formatting differences in an otherwise equal
 * number do not buy a second bucket.
 */
export async function phoneOtpRateLimitKey(phoneNumber: string): Promise<string> {
    const digits = phoneNumber.replace(/\D/g, '');
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(digits));
    const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
    return `ratelimit_phone_otp_${hex.slice(0, 32)}`;
}
