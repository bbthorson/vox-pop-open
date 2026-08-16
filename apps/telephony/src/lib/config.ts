/**
 * Telephony-local config helper. Mirrors apps/web's `APP_CONFIG.BASE_URL`
 * for the values telephony needs after the IVR move, without crossing the
 * tier boundary (apps/telephony's ESLint config bans `@/*` imports from
 * apps/web).
 *
 * Env vars:
 *
 *   - `WEB_BASE_URL` — apps/web's public origin (e.g. `https://voxpop.fm`).
 *     Used to build links embedded in outbound SMS invites (e.g. the /invite
 *     link a first-time caller receives).
 *
 *   - `TELEPHONY_PUBLIC_BASE_URL` — this service's OWN public origin (its
 *     Cloud Run URL). Twilio now calls telephony directly (PR-E4), so the
 *     webhook URLs we hand to Twilio — the voice URL on a provisioned
 *     dedicated number, and the verify-callback URL — must point here, not at
 *     apps/web. Only the paths Twilio calls out-of-band need it; the in-call
 *     TwiML `action` URLs are relative and resolve against the request host.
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

/**
 * This telephony service's own public base URL (its Cloud Run origin). Throws
 * if unset — the Twilio webhook URLs we register out-of-band (dedicated-number
 * voice URL, verify-callback) are addressed to nowhere without it, and Twilio
 * would silently fail to reach us. The trailing slash is stripped so callers
 * can append an absolute path.
 */
export function getTelephonyBaseUrl(): string {
    const v = process.env.TELEPHONY_PUBLIC_BASE_URL;
    if (!v || v.trim().length === 0) {
        throw new Error(
            'TELEPHONY_PUBLIC_BASE_URL is not set — required for the Twilio webhook URLs this service registers (dedicated-number voice URL, verify-callback)',
        );
    }
    return v.replace(/\/$/, '');
}

/**
 * The service that transcodes prompt audio to mp3 — `apps/audio-rendition`, a
 * Hono service on Cloud Run in us-east4, also used by the BFF's reply-download
 * route.
 *
 * The env var is still named `…_FUNCTION_URL` because it predates that
 * extraction: this pointed at the `telephonyAudio` Cloud Function until
 * 2026-08-15, when both were repointed and `functions/` was deleted (migration
 * spec Phase A step 3). The name was left alone deliberately so the cutover was
 * a value change rather than a rename — see § 9, which is emphatic that the
 * endpoint's deployed name is its contract.
 *
 * Returns null when unset rather than throwing: without a rendition service the
 * IVR speaks the prompt title instead of playing its audio, which is a degraded
 * call, not a broken one. A hard throw here would take down every inbound call
 * over a missing optional dependency.
 */
function getRenditionServiceUrl(): string | null {
    const v = process.env.TELEPHONY_AUDIO_FUNCTION_URL;
    if (!v || v.trim().length === 0) return null;
    return v.replace(/\/$/, '');
}

/** The rendition URL Twilio should fetch for a given source blob URL. */
export function buildRenditionUrl(sourceAudioUrl: string): string | null {
    const base = getRenditionServiceUrl();
    if (!base) return null;
    return `${base}?src=${encodeURIComponent(sourceAudioUrl)}`;
}
