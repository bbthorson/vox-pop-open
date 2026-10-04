import type { Context, MiddlewareHandler } from 'hono';
// Default import, not `{ validateRequest }`: twilio is CommonJS, and Node's ESM
// loader (the `tsx` dev server) cannot see its named exports.
import twilio from 'twilio';
import { logger } from '../lib/logger.js';
import { errorEnvelope } from '../lib/error-envelope.js';
import { parseBaseUrlList } from '../lib/config.js';

/**
 * Twilio webhook authentication — the Twilio-facing replacement for
 * `requireSystemAuth` on the SIP routes (PR-E4).
 *
 * Twilio can't present our system-auth bearer, so instead it signs every
 * webhook: `X-Twilio-Signature` is an HMAC-SHA1 over the exact request URL plus
 * the sorted POST body params, keyed by the account's auth token. We recompute
 * it with `TWILIO_AUTH_TOKEN` (Secret Manager in prod) and reject on mismatch —
 * which is what stops anyone else POSTing a forged voicemail at this public,
 * unauthenticated-at-the-network-edge endpoint. Fail-closed throughout.
 *
 * ## The URL has to match byte-for-byte
 *
 * Twilio signs the URL *it* requested — the public https origin. Behind Cloud
 * Run the app sees an internal host, so we rebuild the public URL. Prefer the
 * configured `TELEPHONY_PUBLIC_BASE_URL` (deterministic, and it's the same base
 * we register webhooks against), falling back to the forwarded headers Twilio's
 * request carried through the proxy. The query string is part of the signed URL
 * (the record/handle-input callbacks carry one); the POST body params are the
 * separate `params` arg.
 *
 * ## Body is read once
 *
 * Reading the form here consumes the request stream, so the parsed
 * `URLSearchParams` is stashed on `c.var.twilioForm` for the handler rather than
 * re-parsed from `c.req.raw` (which would come back empty).
 */

declare module 'hono' {
    interface ContextVariableMap {
        twilioForm: URLSearchParams;
    }
}

/**
 * Every URL Twilio might have signed, most likely first.
 *
 * Returns a LIST rather than one string because this service can legitimately
 * be reachable on more than one origin at a time — during an origin migration,
 * Twilio's numbers move over in batches, so some calls arrive on the old host
 * and some on the new one. Committing to a single reconstructed URL means
 * 403ing every number that has not been repointed yet. See
 * `getTelephonyBaseUrls()` for why that window is unavoidable otherwise.
 *
 * The header-derived origin is always included as the last candidate, so a host
 * that was never configured still validates if Twilio's own signature says it
 * called there — the signature, not the config, is the actual authority.
 */
function signedUrlCandidates(c: Context, pathAndQuery: string): string[] {
    const bases = parseBaseUrlList(process.env.TELEPHONY_PUBLIC_BASE_URL);

    const u = new URL(c.req.url);
    const proto = c.req.header('x-forwarded-proto') ?? u.protocol.replace(/:$/, '');
    const host = c.req.header('host') ?? u.host;
    const fromHeaders = `${proto}://${host}`;
    if (!bases.includes(fromHeaders)) bases.push(fromHeaders);

    return bases.map((base) => `${base}${pathAndQuery}`);
}

export const requireTwilioSignature = (): MiddlewareHandler => {
    return async (c, next) => {
        const authToken = process.env.TWILIO_AUTH_TOKEN;
        if (!authToken || authToken.trim().length === 0) {
            logger.error(
                { requestId: c.get('requestId') },
                '[twilio-signature] TWILIO_AUTH_TOKEN unset; refusing webhook',
            );
            return c.json(errorEnvelope(c, 'Telephony not configured'), 503);
        }

        const signature = c.req.header('x-twilio-signature');
        if (!signature) {
            return c.json(errorEnvelope(c, 'Missing Twilio signature'), 403);
        }

        // Consume + parse the form body once; hand it to the handler.
        const form = new URLSearchParams(await c.req.text());
        const params: Record<string, string> = Object.fromEntries(form);

        const reqUrl = new URL(c.req.url);
        const candidates = signedUrlCandidates(c, `${reqUrl.pathname}${reqUrl.search}`);

        // Accept if the signature is valid for ANY origin we answer on. Still
        // fail-closed: every candidate must produce a valid HMAC under our auth
        // token, so a forged request matches none of them.
        if (!candidates.some((url) => twilio.validateRequest(authToken, signature, url, params))) {
            logger.warn(
                { requestId: c.get('requestId'), method: c.req.method, candidates },
                '[twilio-signature] signature validation failed for every candidate URL',
            );
            return c.json(errorEnvelope(c, 'Invalid Twilio signature'), 403);
        }

        c.set('twilioForm', form);
        return next();
    };
};
