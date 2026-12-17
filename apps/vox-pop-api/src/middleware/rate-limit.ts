import type { MiddlewareHandler } from 'hono';
import { rateLimitStore } from '../lib/ports/bindings.js';
import { RateLimitContentionError } from '../lib/ports/rate-limit.js';
import { extractClientIp, rateLimitIpKey, sanitizeClientIp } from '../lib/client-ip.js';
import { isTrustedSystemCaller } from './system-auth.js';
import { logger } from '../lib/logger.js';
import { errorEnvelope } from '../lib/error-envelope.js';
import type { ErrorCode } from '../lib/error-codes.js';
import { isRateLimitDisabledForLocalStack } from '../lib/runtime-env.js';

import { tagEffect } from '../lib/route-effects.js';
/**
 * Rate-limit middleware. Ported verbatim from the deleted `apps/core-api`
 * (Stream 4 E2).
 *
 * Postgres-backed (through `RateLimitStore`), IP-keyed, with a circuit breaker
 * that fails open after 5 consecutive *systemic* store errors (30s cooldown).
 * Per-bucket contention (`RateLimitContentionError`) fails CLOSED: returns 429
 * rather than letting the request through. See `checkRateLimit` below for the
 * rationale. apps/web's shim counts against the same store — it delegates to
 * `/system/rate-limit/check` rather than touching the database.
 *
 * Presets are the shared set, quoted in CLAUDE.md and used by both surfaces:
 *   write / read / auth / hourly / sensitive / burst / standard
 *
 * IP extraction takes the **rightmost** `X-Forwarded-For` entry — that's
 * the IP the trusted reverse proxy added; earlier entries can be spoofed
 * by the client. Private/loopback IPs are rejected so they can't
 * share a single rate-limit bucket.
 */

interface RateLimitOptions {
    limit: number;
    windowMs: number;
    message?: string;
    /**
     * Bucket discriminator — separates counters for presets that share a
     * client. Every preset MUST set this; see `bucketFor()` for why, and
     * for the fallback that covers inline (preset-less) options.
     */
    bucket?: string;
}

export const RATE_LIMITS = {
    /** Create/update operations (10 per 15 min). */
    write: { bucket: 'write', limit: 10, windowMs: 15 * 60 * 1000 } satisfies RateLimitOptions,
    /** Read/list operations (60 per min). */
    read: { bucket: 'read', limit: 60, windowMs: 60 * 1000 } satisfies RateLimitOptions,
    /** Auth-sensitive operations (5 per min). */
    auth: { bucket: 'auth', limit: 5, windowMs: 60 * 1000 } satisfies RateLimitOptions,
    /** Uploads, deletes, maintenance tasks (20 per hour). */
    hourly: { bucket: 'hourly', limit: 20, windowMs: 60 * 60 * 1000 } satisfies RateLimitOptions,
    /** High-impact operations: org creation, AI generation (5 per hour). */
    sensitive: { bucket: 'sensitive', limit: 5, windowMs: 60 * 60 * 1000 } satisfies RateLimitOptions,
    /** Frequent writes: session management, autosave (20 per min). */
    burst: { bucket: 'burst', limit: 20, windowMs: 60 * 1000 } satisfies RateLimitOptions,
    /** Moderate operations: RSS imports (10 per min). */
    standard: { bucket: 'standard', limit: 10, windowMs: 60 * 1000 } satisfies RateLimitOptions,
    /** Bulk export pages (10 per min): each page probes up to 50 renditions upstream. */
    export: { bucket: 'export', limit: 10, windowMs: 60 * 1000 } satisfies RateLimitOptions,
} as const;

/**
 * Bucket segment of the store key.
 *
 * Without this, every preset shared one `ratelimit_<ip>` doc: the 60/min
 * `read` checks a client makes while browsing incremented the same counter
 * `write` (10 per 15 min) then tested, so ordinary reads exhausted the write
 * allowance and creates 429'd. Presets must count independently.
 *
 * The `limit`x`windowMs` fallback separates inline options (no preset) that
 * differ in configuration — but two inline call sites sharing a limit and
 * window still share a bucket, since nothing distinguishes them. Only an
 * explicit `bucket` guarantees separation, which is why every preset sets one.
 *
 * Must stay identical to `bucketFor()` in `packages/bff-client/rate-limit.ts` —
 * apps/web builds keys on its side and sends them to `/system/rate-limit/check`,
 * so a divergence silently splits or merges buckets across the two backends.
 */
function bucketFor(options: RateLimitOptions): string {
    return options.bucket ?? `${options.limit}x${options.windowMs}`;
}

// Circuit breaker state — module-scoped intentionally so it persists across
// requests within the same Cloud Run instance. Policy, not storage: it counts
// *systemic* store failures regardless of which binding produced them.
let consecutiveFailures = 0;
let circuitOpenUntil = 0;
const CIRCUIT_FAILURE_THRESHOLD = 5;
const CIRCUIT_COOLDOWN_MS = 30_000;

/**
 * Result of a single rate-limit check. Discriminator is `allowed`:
 *
 *   - `allowed: true` — caller may proceed (under limit, or fail-open
 *     because the store is throwing systemic errors and the circuit is
 *     open).
 *   - `allowed: false` — caller is blocked. Two sub-cases:
 *     - The bucket's count met or exceeded `limit` (normal rate-limit hit).
 *     - Per-bucket contention, which the store reports as
 *       `RateLimitContentionError`. Many concurrent writers on the same bucket
 *       is what the rate limit is supposed to catch — fail closed.
 *
 * Discrimination is intentionally opaque to callers: they should respond
 * with 429 for any `allowed: false`. Surfacing the sub-reason would invite
 * UI branching on an internal implementation detail.
 */
interface CheckRateLimitResult {
    allowed: boolean;
}

/**
 * Run one rate-limit check through the bound store.
 *
 * Pure function — no Hono context binding. Used by the `rateLimit(...)`
 * middleware factory below, and by `/system/rate-limit/check` on apps/web's
 * behalf.
 *
 * @param key — the store key, typically `ratelimit_<bucket>_<ip>`, where
 *              `<bucket>` separates presets so their counters don't share a
 *              row (see `bucketFor`).
 * @param options — limit + windowMs.
 * @param requestId — optional, threaded into log lines for correlation.
 */
export async function checkRateLimit(
    key: string,
    options: RateLimitOptions,
    requestId?: string,
): Promise<CheckRateLimitResult> {
    // Circuit breaker: the store is failing; fail open.
    if (consecutiveFailures >= CIRCUIT_FAILURE_THRESHOLD) {
        if (Date.now() < circuitOpenUntil) {
            logger.warn({ requestId }, '[rate-limit] circuit open — skipping');
            return { allowed: true };
        }
        consecutiveFailures = CIRCUIT_FAILURE_THRESHOLD - 1;
    }

    try {
        const allowed = await rateLimitStore.hit(key, options.limit, options.windowMs);
        consecutiveFailures = 0;

        if (!allowed) {
            logger.warn({ requestId, key, limit: options.limit }, '[rate-limit] exceeded');
            return { allowed: false };
        }
        return { allowed: true };
    } catch (error: unknown) {
        // The two kinds of failure mean opposite things, and only the store
        // knows its own error codes — so the distinction arrives as a type
        // rather than as something guessed at here. See `lib/ports/rate-limit.ts`.
        if (error instanceof RateLimitContentionError) {
            // Many concurrent writers on the SAME bucket — which is exactly
            // what the rate limit is supposed to catch. Fail CLOSED.
            //
            // Trade-off: legitimate bursts from shared-NAT IPs (corporate VPNs)
            // will get 429s under contention. That's acceptable — they ARE
            // exceeding the per-IP rate, and the alternative is letting
            // attackers bypass the limiter by simply hammering one bucket.
            //
            // Not counted toward the systemic circuit breaker: this is expected
            // per-bucket behaviour, not a store-wide failure, and counting it
            // would let one aggressive caller trip the breaker and fail-open
            // rate limiting for everyone.
            logger.warn(
                { error, requestId, key },
                '[rate-limit] contention on bucket — failing closed',
            );
            return { allowed: false };
        }

        consecutiveFailures++;
        if (consecutiveFailures >= CIRCUIT_FAILURE_THRESHOLD) {
            circuitOpenUntil = Date.now() + CIRCUIT_COOLDOWN_MS;
            logger.error(
                { error, cooldownMs: CIRCUIT_COOLDOWN_MS },
                `[rate-limit] circuit opened after ${CIRCUIT_FAILURE_THRESHOLD} systemic failures`,
            );
        } else {
            logger.error({ error }, '[rate-limit] store systemic error');
        }
        // Fail-OPEN on systemic errors — a store outage shouldn't take the
        // whole API down. Per-bucket contention is handled above, and fails
        // closed.
        return { allowed: true };
    }
}

/**
 * Headers first-party Workers (`apps/web`, `apps/public`) attach when proxying
 * SSR reads through `serverProxy` to the BFF.
 *
 * Worker-to-Worker `fetch()` requests arrive with Cloudflare's shared egress
 * address (`2a06:98c0:3600::103` → `/64` bucket `2a06:98c0:3600:0::`), which
 * collapsed every anonymous public read and every dashboard SSR read into one
 * platform-wide 60/min bucket — a single `.env` scanner hitting `voxpop.audio`
 * exhausted it and 429'd creators loading `inbox.voxpop.audio` (2026-12-17).
 *
 * `x-voxpop-client-ip` is trusted ONLY when `x-system-auth` verifies as `web`
 * or `public` via constant-time comparison against their per-caller secrets;
 * unauthenticated callers cannot spoof it.
 */
const FORWARDED_CLIENT_IP_HEADER = 'x-voxpop-client-ip';
const SYSTEM_AUTH_PROXY_HEADER = 'x-system-auth';
const TRUSTED_IP_PROXY_CALLERS = ['web', 'public'] as const;

function resolveRateLimitIp(req: Request): string {
    const forwarded = req.headers.get(FORWARDED_CLIENT_IP_HEADER);
    if (forwarded && isTrustedSystemCaller(req.headers.get(SYSTEM_AUTH_PROXY_HEADER), TRUSTED_IP_PROXY_CALLERS)) {
        const sanitized = sanitizeClientIp(forwarded);
        if (sanitized !== 'unknown') return sanitized;
    }
    return extractClientIp(req);
}

/**
 * Build a rate-limit middleware with the given options. Call per-route:
 *
 *   app.get('/api/v1/handles', rateLimit(RATE_LIMITS.read), async (c) => { ... })
 */
export const rateLimit = (options: RateLimitOptions, customKey?: string): MiddlewareHandler => {
    return tagEffect(async (c, next) => {
        // The e2e stack only — see `isRateLimitDisabledForLocalStack()`.
        if (isRateLimitDisabledForLocalStack()) return next();

        let bucketIdentity: string;
        if (customKey) {
            bucketIdentity = customKey;
        } else {
            // Authenticated routes run `requireAuth()` / `optionalAuth()` before
            // `rateLimit()`. Keying by verified `viewerUid` isolates every
            // signed-in user from shared NATs, mobile carriers, and Cloudflare
            // Worker SSR egress (`2a06:98c0:3600::103`), and prevents an
            // anonymous flood on public routes from starving signed-in creators.
            const viewerUid = c.get('viewerUid');
            if (viewerUid) {
                bucketIdentity = `uid_${viewerUid}`;
            } else {
                const ip = resolveRateLimitIp(c.req.raw);
                // H5 hop-count detector: emits the raw XFF chain + the IP we extracted,
                // so a known-source request can confirm the TRUSTED_PROXY_HOPS offset in
                // client-ip.ts (which names this line as its detector — if `clientIp`
                // starts showing a Google infra IP or `unknown`, the hop count moved).
                //
                // At DEBUG, not info: the offset was verified and the fix shipped
                // 2026-07-21 (docs/tech-debt.md), and every route on this service
                // carries a rate limit — so at info this logged a client IP on
                // literally every request. Kept rather than deleted so the detector
                // survives; raise the log level to re-arm it.
                logger.debug(
                    {
                        requestId: c.get('requestId'),
                        xff: c.req.header('x-forwarded-for') ?? null,
                        cfConnectingIp: c.req.header('cf-connecting-ip') ?? null,
                        forwardedClientIp: c.req.header(FORWARDED_CLIENT_IP_HEADER) ?? null,
                        clientIp: ip,
                    },
                    '[rate-limit] client-ip diagnostic',
                );
                // The detector the debug line above cannot be, because it is off by
                // default. `'unknown'` is a real bucket, so an unresolvable address does
                // not fail open — it collapses every such caller into ONE bucket and
                // turns a per-IP limit into a platform-wide one. That is what shipped
                // with the Cloudflare cutover (#912) and went unnoticed for a day: no
                // error, no 5xx, just `write` (10 per 15 min) applying to everybody at
                // once. Warned unconditionally so the next topology move announces
                // itself instead of being diagnosed from a `wrangler tail`.
                if (ip === 'unknown') {
                    logger.warn(
                        { requestId: c.get('requestId'), source: process.env.CLIENT_IP_SOURCE ?? 'xff' },
                        '[rate-limit] client IP unresolvable — this caller shares one bucket with every other unresolvable caller',
                    );
                }
                bucketIdentity = rateLimitIpKey(ip);
            }
        }

        const key = `ratelimit_${bucketFor(options)}_${bucketIdentity}`;
        const result = await checkRateLimit(key, options, c.get('requestId'));
        if (!result.allowed) {
            return c.json(
                errorEnvelope(c, options.message || 'Too many requests', { code: 'rate_limited' satisfies ErrorCode }),
                429,
            );
        }
        return next();
    }, { kind: 'rate-limited', limit: options.limit, windowMs: options.windowMs });
};
