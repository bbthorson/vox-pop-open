/**
 * Minimal `fetch()` client for the two Twilio Verify v2 endpoints the BFF uses:
 *   - `POST /v2/Services/{ServiceSid}/Verifications` (send SMS OTP)
 *   - `POST /v2/Services/{ServiceSid}/VerificationCheck` (verify 6-digit code)
 *
 * ## Why plain `fetch()` instead of the `twilio` Node SDK
 *
 * `apps/vox-pop-api` runs on Cloudflare Workers (`workerd`). The `twilio` SDK
 * pulls in `axios`, `https-proxy-agent`, `qs`, and `jsonwebtoken` solely to
 * POST two form-encoded Basic-Auth requests. A minor transitive bump of
 * `axios` to `1.20.0` set `cache: 'default'` on every `Request` its fetch
 * adapter constructed, which `workerd` rejects with
 * `TypeError: Unsupported cache mode: default` (axios/axios#11192) — taking
 * down every on-site OTP reply in production while Node-only unit tests stayed
 * green.
 *
 * Calling Twilio Verify directly with native `fetch()` removes `twilio` and
 * `axios` from the BFF Worker bundle completely, keeps the transport identical
 * between Node and `workerd`, and surfaces Twilio's JSON error `code` directly
 * on `TwilioVerifyError` for `classifyOtpSendFailure`.
 */

const TWILIO_VERIFY_BASE_URL = 'https://verify.twilio.com/v2';
const REQUEST_TIMEOUT_MS = 15_000;

export interface TwilioVerifyConfig {
    accountSid: string;
    authToken: string;
    serviceSid: string;
}

/**
 * Error thrown when Twilio Verify answers with a non-2xx HTTP status.
 *
 * Carries numeric `code` (Twilio's error dictionary code, e.g. `60200`,
 * `60205`, `60410`, `20003`) so `classifyOtpSendFailure` in
 * `lib/twilio-verify-errors.ts` maps it to the right user-facing status/code.
 */
export class TwilioVerifyError extends Error {
    readonly status: number;
    readonly code?: number;
    readonly moreInfo?: string;

    constructor(message: string, opts: { status: number; code?: number; moreInfo?: string }) {
        super(message);
        this.name = 'TwilioVerifyError';
        this.status = opts.status;
        if (opts.code !== undefined) this.code = opts.code;
        if (opts.moreInfo !== undefined) this.moreInfo = opts.moreInfo;
    }
}

export function getTwilioVerifyConfig(): TwilioVerifyConfig | null {
    const accountSid = process.env.TWILIO_ACCOUNT_SID;
    const authToken = process.env.TWILIO_AUTH_TOKEN;
    const serviceSid = process.env.TWILIO_VERIFY_SERVICE_SID;

    if (!accountSid || !authToken || !serviceSid) {
        return null;
    }
    return { accountSid, authToken, serviceSid };
}

/**
 * Non-secret configuration summary for `GET /health`.
 * Never returns credentials — only whether all three Verify env vars are set.
 */
export function twilioVerifyHealth(): { configured: boolean } {
    return { configured: getTwilioVerifyConfig() !== null };
}

function basicAuthHeader(accountSid: string, authToken: string): string {
    return `Basic ${btoa(`${accountSid}:${authToken}`)}`;
}

async function postVerifyForm(
    config: TwilioVerifyConfig,
    endpoint: 'Verifications' | 'VerificationCheck',
    fields: Record<string, string>,
): Promise<{ status: string }> {
    const url = `${TWILIO_VERIFY_BASE_URL}/Services/${encodeURIComponent(config.serviceSid)}/${endpoint}`;
    const body = new URLSearchParams(fields).toString();

    const res = await fetch(url, {
        method: 'POST',
        headers: {
            Authorization: basicAuthHeader(config.accountSid, config.authToken),
            'Content-Type': 'application/x-www-form-urlencoded',
            Accept: 'application/json',
        },
        body,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;

    if (!res.ok) {
        const message =
            typeof data?.message === 'string' && data.message.length > 0
                ? data.message
                : `Twilio Verify request failed with HTTP ${res.status}`;
        const code =
            typeof data?.code === 'number' && Number.isInteger(data.code) ? data.code : undefined;
        const moreInfo = typeof data?.more_info === 'string' ? data.more_info : undefined;
        throw new TwilioVerifyError(message, { status: res.status, code, moreInfo });
    }

    const status = typeof data?.status === 'string' ? data.status : '';
    return { status };
}

export function createVerification(
    config: TwilioVerifyConfig,
    params: { to: string; channel: 'sms' },
): Promise<{ status: string }> {
    return postVerifyForm(config, 'Verifications', {
        To: params.to,
        Channel: params.channel,
    });
}

export function checkVerification(
    config: TwilioVerifyConfig,
    params: { to: string; code: string },
): Promise<{ status: string }> {
    return postVerifyForm(config, 'VerificationCheck', {
        To: params.to,
        Code: params.code,
    });
}
