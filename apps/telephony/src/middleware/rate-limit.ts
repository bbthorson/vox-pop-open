import type { MiddlewareHandler } from 'hono';
import { apiRequest, ApiClientError } from '../lib/api-client.js';
import { errorEnvelope } from '../lib/error-envelope.js';
import { logger } from './../lib/logger.js';

/**
 * Rate limiting for the telephony Worker.
 *
 * ## There wasn't any
 *
 * Not a preset that was too loose — no rate-limit middleware existed in this
 * service at all, while every route in it spends real money:
 *
 *   - `GET /users/me/phone-lookup` is a billed Twilio Lookup per call.
 *   - `POST /users/me/call-forwarding` buys a Twilio number (~$1.15/mo,
 *     recurring, released by hand).
 *   - `POST /users/me/call-forwarding/verify` places a billed outbound PSTN
 *     call — to a number the caller chose.
 *   - `POST /webhooks/sip/record` writes a reply post and can send an SMS.
 *
 * The BFF has had per-route limits since the first audit; telephony was where
 * the money actually leaves, and it was the one tier with none.
 *
 * ## Why it calls the BFF rather than counting locally
 *
 * A Worker has no shared memory between isolates, so an in-process counter
 * limits nothing — each isolate would have its own allowance and the effective
 * limit would be "however many isolates Cloudflare felt like". The BFF already
 * owns a Postgres-backed counter with a circuit breaker and settled fail
 * semantics (`middleware/rate-limit.ts` there), and exposes it at
 * `POST /api/v1/system/rate-limit/check` precisely so a sibling service can
 * share the same buckets. Telephony is now a caller on that route's allowlist.
 *
 * ## Fail-open, matching every other consumer
 *
 * A BFF that is down or slow must not take telephony's inbound call path with
 * it: a caller who cannot leave a voicemail because a rate-limit *check* failed
 * has lost something real, while an unlimited window during an outage is a cost
 * risk bounded by the outage. `packages/bff-client/rate-limit.ts` makes the same
 * call for apps/web, and the failure is logged at error rather than swallowed.
 *
 * ## Keys
 *
 * `bucketFor` must stay identical to the BFF's and to bff-client's — apps build
 * keys on their side and send them over, so a divergence silently splits or
 * merges buckets across services.
 */

export interface TelephonyRateLimitOptions {
    /** Bucket segment of the key. Keeps presets counting independently. */
    bucket: string;
    /** Requests permitted per window. */
    limit: number;
    /** Window duration, ms. The BFF caps this at 24h. */
    windowMs: number;
    /** Human-readable 429 message. */
    message?: string;
}

/**
 * Presets, named for what they protect rather than for a generic tier — every
 * one of these guards a specific spend, and the numbers come from what that
 * spend costs rather than from a house default.
 */
export const TELEPHONY_RATE_LIMITS = {
    /** Reads of a config the caller already owns. Cheap; a burst is a UI retry. */
    read: {
        bucket: 'telephony_read',
        limit: 60,
        windowMs: 60 * 1000,
    },
    /** Teardown. Not gated on plan (see the route note), but still bounded. */
    write: {
        bucket: 'telephony_write',
        limit: 10,
        windowMs: 15 * 60 * 1000,
    },
    /**
     * A billed Twilio Lookup per request. 20/hour is generous for a setup form
     * that does one lookup per submitted number and mean for a script.
     */
    lookup: {
        bucket: 'telephony_lookup',
        limit: 20,
        windowMs: 60 * 60 * 1000,
        message: 'Too many phone lookups. Try again later.',
    },
    /**
     * Buys a recurring Twilio number, or places a billed outbound call to a
     * caller-chosen number. 5/hour, the same shape as the BFF's `sensitive`.
     */
    spend: {
        bucket: 'telephony_spend',
        limit: 5,
        windowMs: 60 * 60 * 1000,
        message: 'Too many attempts. Try again in an hour.',
    },
    /**
     * Voicemails accepted from one calling number. High enough that a real
     * person leaving several messages is unaffected, low enough that a
     * dialer looping the IVR stops being free.
     */
    caller: {
        bucket: 'telephony_caller',
        limit: 20,
        windowMs: 60 * 60 * 1000,
    },
} as const satisfies Record<string, TelephonyRateLimitOptions>;

/** Must stay identical to `bucketFor` in the BFF and in bff-client. */
function bucketFor(options: TelephonyRateLimitOptions): string {
    return options.bucket ?? `${options.limit}x${options.windowMs}`;
}

/**
 * Ask the BFF whether `subject` may proceed under `options`.
 *
 * Returns `true` when allowed — including when the check itself failed, which
 * is the fail-open documented above.
 */
export async function checkRateLimit(
    subject: string,
    options: TelephonyRateLimitOptions,
    requestId?: string,
): Promise<boolean> {
    // The BFF's key schema rejects slashes and the `.`/`..` segments, and a raw
    // subject can be a phone number or a uid. Both are already safe, but the
    // replacement is cheap and means a future subject cannot 400 the check into
    // failing open by accident.
    const key = `ratelimit_${bucketFor(options)}_${subject.replace(/[/.]/g, '_')}`;

    try {
        await apiRequest('/api/v1/system/rate-limit/check', {
            method: 'POST',
            auth: { mode: 'system' },
            body: { key, limit: options.limit, windowMs: options.windowMs, message: options.message },
            requestId,
        });
        return true;
    } catch (err) {
        if (err instanceof ApiClientError && err.status === 429) {
            return false;
        }
        logger.error({ err, key, requestId }, '[rate-limit] check failed — allowing the request');
        return true;
    }
}

/**
 * Rate-limit middleware keyed by a subject the caller derives from the request.
 *
 * `subject` is a function rather than a fixed key because the thing being
 * limited differs by route: a uid on the user-facing routes (resolved by
 * `requireVerifiedUser`, so this must be mounted *after* it), the calling
 * number on a webhook. Returning `null` skips the check — there is nothing to
 * key on, and a shared fallback bucket would let one caller exhaust everyone's
 * allowance.
 */
/** The Hono context a subject function receives. Named so callers can type theirs. */
export type RateLimitContext = Parameters<MiddlewareHandler>[0];

export const rateLimit = (
    options: TelephonyRateLimitOptions,
    subject: (c: RateLimitContext) => string | null,
): MiddlewareHandler => {
    return async (c, next) => {
        const key = subject(c);
        if (!key) return next();

        const allowed = await checkRateLimit(key, options, c.get('requestId'));
        if (!allowed) {
            return c.json(
                errorEnvelope(c, options.message ?? 'Too many requests', { code: 'RATE_LIMITED' }),
                429,
            );
        }
        return next();
    };
};

/** The subject every user-facing route uses: the BFF-resolved viewer uid. */
export const byViewerUid = (c: RateLimitContext): string | null =>
    (c.get('viewerUid') as string | undefined) ?? null;
