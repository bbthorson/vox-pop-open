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
 *
 *   - `ANTIPHONY_RENDITIONS` — `true` to fetch mp3 renditions from Antiphony's
 *     own audio route instead of `apps/audio-rendition`. **Unset by default**,
 *     and unsetting it is the rollback. See `buildRenditionUrl`.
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
    return getTelephonyBaseUrls()[0];
}

/**
 * Every origin this service may be reached on, in preference order.
 *
 * `TELEPHONY_PUBLIC_BASE_URL` accepts a COMMA-SEPARATED list, and the reason is
 * migration safety. Twilio stores the webhook URL on each number and signs the
 * URL it actually called; `requireTwilioSignature` rebuilds that URL from this
 * config to check the HMAC. So the config and Twilio's stored URL must agree —
 * and during an origin move they cannot both change in the same instant.
 * Whichever flips first, the other is wrong, and every inbound call 403s until
 * the second one lands.
 *
 * Listing both origins closes that window: the signature check accepts either,
 * so Twilio's numbers can be migrated at whatever pace suits with no dropped
 * calls. Drop the stale entry once `repoint-twilio-webhooks.mjs` reports
 * nothing left pointing at it.
 *
 * This is NOT a weakening of the check. Each candidate URL still has to produce
 * a valid HMAC under `TWILIO_AUTH_TOKEN`, which only Twilio can compute; all
 * this widens is which of OUR origins we are willing to have been called on.
 *
 * The FIRST entry is canonical — it is what gets written onto newly provisioned
 * numbers, so it must be the origin you are migrating *to*.
 */
export function getTelephonyBaseUrls(): string[] {
    const urls = parseBaseUrlList(process.env.TELEPHONY_PUBLIC_BASE_URL);
    if (urls.length === 0) {
        throw new Error(
            'TELEPHONY_PUBLIC_BASE_URL is not set — required for the Twilio webhook URLs this service registers (dedicated-number voice URL, verify-callback)',
        );
    }
    return urls;
}

/**
 * Split and normalise the comma-separated origin list. Non-throwing, so the
 * signature middleware can use it too — that path must degrade to the
 * request-derived origin rather than blow up, since a rejected webhook is a
 * dropped phone call.
 *
 * Shared with `getTelephonyBaseUrls` deliberately: this was briefly parsed in
 * two places, and two parsers of one env var drift — one trims trailing
 * slashes, the other stops, and webhooks start failing on a URL that differs
 * by one character.
 */
export function parseBaseUrlList(raw: string | undefined): string[] {
    return (raw ?? '')
        .split(',')
        .map((s) => s.trim().replace(/\/$/, ''))
        .filter((s) => s.length > 0);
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

/**
 * Whether Antiphony serves renditions itself, off its own audio route.
 *
 * The cutover flag for moving off `apps/audio-rendition`. Unset, nothing
 * changes — which is the point: this lands dark, and turning it on is one
 * variable, reversible by unsetting it. Same shape as the repointing in
 * migration spec Phase A step 3, and for the same reason: the callers here are
 * live Twilio `<Play>` fetches, so the cutover has to be a value change with a
 * one-step undo rather than a deploy.
 *
 * **Do not set this until Antiphony can actually serve `?format=mp3`.** That
 * needs its Worker deployed (it currently serves an older Cloud Run revision
 * with no `format` support at all), its transcode service deployed, and — per
 * `specs/cloudflare-migration.md` § Open questions in that repo — the IP-keyed
 * rate limit on its audio route resolved. Twilio fetches from a small pool of
 * addresses, so every concurrent call would share a handful of buckets.
 */
function antiphonyServesRenditions(): boolean {
    return process.env.ANTIPHONY_RENDITIONS === 'true';
}

/**
 * Antiphony's own rendition URL for a prompt, or null when the source is not
 * one of its audio-proxy URLs.
 *
 * ## Why this is a query-parameter append and not a translation
 *
 * The routing contract hands us `AudioEmbedView.url`, and since Antiphony's
 * contract `0.5.0` that is its audio proxy — `…/api/v1/audio?url=blobs/{app}/{cid}`
 * — rather than a signed storage URL. Asking for a rendition of it is therefore
 * `&format=mp3` on a URL we already have. No CID to extract, no bucket to know,
 * no second service in the path.
 *
 * ## Why it validates instead of just appending
 *
 * `format` means nothing to any other host. An older record carrying a signed
 * GCS URL, or the `original` fallback, would take the parameter silently and
 * serve webm/opus — which Twilio plays as a minute of static and reports as
 * success. That is the exact failure `isTwilioPlayable` exists to prevent, so
 * this refuses anything that is not recognisably an Antiphony audio-proxy URL
 * and lets the caller fall back.
 */
export function antiphonyRenditionUrl(sourceAudioUrl: string, format = 'mp3'): string | null {
    let url: URL;
    try {
        url = new URL(sourceAudioUrl);
    } catch {
        return null;
    }
    if (url.protocol !== 'https:') return null;
    // The audio proxy, and nothing else on that host. Matching the path rather
    // than only the origin keeps a stray URL on the same domain from being
    // decorated with a parameter it does not understand.
    if (!url.pathname.endsWith('/api/v1/audio')) return null;
    // No `url` parameter means no blob to derive from.
    if (!url.searchParams.get('url')) return null;

    url.searchParams.set('format', format);
    return url.toString();
}

/**
 * The rendition URL Twilio should fetch for a given source blob URL.
 *
 * Prefers Antiphony's own `?format=` when this deployment has opted in AND the
 * source is one of its proxy URLs; otherwise the standalone rendition service,
 * which is the behaviour every deployment gets today.
 */
export function buildRenditionUrl(sourceAudioUrl: string): string | null {
    if (antiphonyServesRenditions()) {
        const direct = antiphonyRenditionUrl(sourceAudioUrl);
        // Falls through rather than returning null: a source Antiphony cannot
        // serve a rendition for is exactly when the old service is still worth
        // asking, and it is still deployed.
        if (direct) return direct;
    }

    const base = getRenditionServiceUrl();
    if (!base) return null;
    return `${base}?src=${encodeURIComponent(sourceAudioUrl)}`;
}
