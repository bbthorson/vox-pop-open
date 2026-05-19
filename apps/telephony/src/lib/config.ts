/**
 * Telephony-local config helper. Mirrors apps/web's `APP_CONFIG.BASE_URL`
 * for the values telephony needs after the IVR move, without crossing the
 * tier boundary (apps/telephony's ESLint config bans `@/*` imports from
 * apps/web).
 *
 * Env vars:
 *
 *   - `WEB_BASE_URL` — apps/web's public origin (e.g. `https://voxpop.fm`).
 *     Used to build links embedded in outbound SMS invites and to compose
 *     the SIP webhook URL Twilio calls back to (which today still lives
 *     on apps/web as a thin proxy to telephony — PR-E4 will flip Twilio
 *     to call telephony directly).
 *
 *   - `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER` —
 *     read directly from `process.env` by `twilio-numbers.ts`, `sms.ts`,
 *     and `lookup.ts`. Kept inline (not behind this helper) so the
 *     Twilio-credentials path stays obvious to readers.
 */

/**
 * apps/web's public base URL. Used to compose links in outbound SMS and
 * the Twilio webhook callback URL. Throws if unset — the SMS / Twilio
 * provisioning paths are misconfigured without it.
 */
export function getWebBaseUrl(): string {
    const v = process.env.WEB_BASE_URL;
    if (!v || v.trim().length === 0) {
        throw new Error(
            'WEB_BASE_URL is not set — required for SMS invite links and Twilio webhook callbacks',
        );
    }
    return v.replace(/\/$/, '');
}
