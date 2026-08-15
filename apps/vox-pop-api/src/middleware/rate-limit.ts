import type { MiddlewareHandler } from 'hono';
import { getAdminDb, getAdmin } from '../lib/firebase-admin.js';
import { extractClientIp } from '../lib/client-ip.js';
import { logger } from '../lib/logger.js';
import { errorEnvelope } from '../lib/error-envelope.js';

import { tagEffect } from '../lib/route-effects.js';
/**
 * Rate-limit middleware. Ported verbatim from the deleted `apps/core-api`
 * (Stream 4 E2).
 *
 * Firestore-backed, IP-keyed, with a circuit breaker that fails open after
 * 5 consecutive *systemic* Firestore errors (30s cooldown). Per-bucket
 * transaction contention (ABORTED / FAILED_PRECONDITION) fails CLOSED:
 * returns 429 rather than letting the request through. See `checkRateLimit`
 * below for the rationale. Writes to the same `rate_limits` collection
 * apps/web's shim counts against (it delegates here rather than touching
 * Firestore) — splitting collections per backend is a deferred follow-up.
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
} as const;

/**
 * Bucket segment of the Firestore key.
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
// requests within the same Cloud Run instance.
let consecutiveFailures = 0;
let circuitOpenUntil = 0;
const CIRCUIT_FAILURE_THRESHOLD = 5;
const CIRCUIT_COOLDOWN_MS = 30_000;

/**
 * Result of a single rate-limit check. Discriminator is `allowed`:
 *
 *   - `allowed: true` — caller may proceed (under limit, or fail-open
 *     because Firestore is throwing systemic errors and the circuit is
 *     open).
 *   - `allowed: false` — caller is blocked. Two sub-cases:
 *     - The bucket's count met or exceeded `limit` (normal rate-limit hit).
 *     - Per-bucket transaction contention from Firestore (Admin SDK
 *       already retried; getting ABORTED/FAILED_PRECONDITION means many
 *       concurrent writers are hammering the same bucket, which is what
 *       the rate limit is supposed to catch — fail closed).
 *
 * Discrimination is intentionally opaque to callers: they should respond
 * with 429 for any `allowed: false`. Surfacing the sub-reason would invite
 * UI branching on an internal implementation detail.
 */
interface CheckRateLimitResult {
    allowed: boolean;
}

/**
 * Run a rate-limit check against the `rate_limits/{key}` doc in Firestore.
 *
 * Pure function — no Hono context binding. Used by the `rateLimit(...)`
 * middleware factory below.
 *
 * @param key — the Firestore doc id under `rate_limits/`. Typically
 *              `ratelimit_<bucket>_<ip>`, where `<bucket>` separates presets
 *              so their counters don't share a doc (see `bucketFor`).
 * @param options — limit + windowMs.
 * @param requestId — optional, threaded into log lines for correlation.
 */
export async function checkRateLimit(
    key: string,
    options: RateLimitOptions,
    requestId?: string,
): Promise<CheckRateLimitResult> {
    // Circuit breaker: Firestore is failing; fail open.
    if (consecutiveFailures >= CIRCUIT_FAILURE_THRESHOLD) {
        if (Date.now() < circuitOpenUntil) {
            logger.warn({ requestId }, '[rate-limit] circuit open — skipping');
            return { allowed: true };
        }
        consecutiveFailures = CIRCUIT_FAILURE_THRESHOLD - 1;
    }

    const db = getAdminDb();
    const admin = getAdmin();
    const docRef = db.collection('rate_limits').doc(key);
    const now = Date.now();

    try {
        const isLimited = await db.runTransaction(async (t) => {
            const doc = await t.get(docRef);
            const data = doc.data();

            if (!doc.exists || (data && now > data.resetTime)) {
                const resetTime = now + options.windowMs;
                // expiresAt: Firestore Timestamp for TTL auto-deletion,
                // 1 hour after window close (buffer for in-flight reqs).
                const expiresAt = admin.firestore.Timestamp.fromMillis(resetTime + 60 * 60 * 1000);
                t.set(docRef, { count: 1, resetTime, expiresAt });
                return false;
            }
            if (data && data.count >= options.limit) {
                return true;
            }
            t.update(docRef, { count: (data?.count ?? 0) + 1 });
            return false;
        });

        consecutiveFailures = 0;

        if (isLimited) {
            logger.warn({ requestId, key, limit: options.limit }, '[rate-limit] exceeded');
            return { allowed: false };
        }
        return { allowed: true };
    } catch (error: unknown) {
        // Discriminate between "systemic failure" (Firestore is down; trip
        // the circuit) and "per-request contention" (concurrent writes on
        // the SAME rate-limit bucket — e.g. one hot IP). Per-request errors
        // must NOT increment the global counter, or a single aggressive
        // caller could trip the circuit and fail-open rate limiting for
        // everyone by hammering their own bucket.
        //
        // Firestore grpc error codes:
        //   - ABORTED (10): transaction conflict / contention — per-bucket, expected
        //     under concurrent load on the same doc. Don't count.
        //   - FAILED_PRECONDITION (9): stale data in transaction — same, per-bucket.
        //   - DEADLINE_EXCEEDED (4): could be systemic OR contention timeout.
        //     Treat as systemic (rare enough it's not worth tolerating silently).
        //   - Everything else (UNAVAILABLE, INTERNAL, UNAUTHENTICATED, etc.): systemic.
        //
        // The `code` field is set by @google-cloud/firestore error types;
        // we check it structurally rather than importing the full error
        // type because the Admin SDK's error hierarchy isn't exported.
        const code = (error as { code?: number | string } | null)?.code;
        const isPerRequest = code === 10 || code === 'ABORTED' || code === 9 || code === 'FAILED_PRECONDITION';

        if (isPerRequest) {
            // Per-bucket contention: the Firestore Admin SDK already retried
            // the transaction internally before this error bubbled up. Getting
            // ABORTED here means many concurrent writers on the SAME bucket
            // — which is exactly what the rate limit is supposed to catch.
            // Fail CLOSED.
            //
            // Trade-off: legitimate bursts from shared-NAT IPs (corporate VPNs)
            // will get 429s under contention. That's acceptable — they ARE
            // exceeding the per-IP rate, and the alternative is letting
            // attackers bypass the limiter by simply hammering one bucket.
            //
            // Not counted toward the systemic circuit breaker, since this is
            // expected per-bucket behavior, not a Firestore-wide failure.
            logger.warn(
                { error, requestId, key },
                '[rate-limit] transaction contention on bucket — failing closed',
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
            logger.error({ error }, '[rate-limit] firestore systemic error');
        }
        // Fail-OPEN on systemic Firestore errors — a Firestore outage
        // shouldn't take the whole API down. Per-bucket contention is
        // handled above and fails closed.
        return { allowed: true };
    }
}

/**
 * Build a rate-limit middleware with the given options. Call per-route:
 *
 *   app.get('/api/v1/handles', rateLimit(RATE_LIMITS.read), async (c) => { ... })
 */
export const rateLimit = (options: RateLimitOptions, customKey?: string): MiddlewareHandler => {
    return tagEffect(async (c, next) => {
        const xff = c.req.header('x-forwarded-for');
        const ip = extractClientIp(xff);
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
            { requestId: c.get('requestId'), xff: xff ?? null, clientIp: ip },
            '[rate-limit] xff diagnostic',
        );
        const key = `ratelimit_${bucketFor(options)}_${customKey || ip}`;
        const result = await checkRateLimit(key, options, c.get('requestId'));
        if (!result.allowed) {
            return c.json(
                errorEnvelope(c, options.message || 'Too many requests', { code: 'RATE_LIMITED' }),
                429,
            );
        }
        return next();
    }, { kind: 'rate-limited', limit: options.limit, windowMs: options.windowMs });
};
