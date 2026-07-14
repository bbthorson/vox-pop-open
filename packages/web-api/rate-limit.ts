import { NextRequest, NextResponse } from 'next/server';
import logger from './logger';

/**
 * Rate-limit shim. Calls the sibling service's `POST
 * /api/v1/system/rate-limit/check` (system-auth, shared-secret bearer)
 * instead of touching Firestore directly via `firebase-admin`. PR-F3b
 * stage 1.
 *
 * Stream 4 F7 G2: the check endpoint moved off the retiring core-api onto
 * the Vox Pop BFF (which already serves this route). We prefer
 * `VOXPOP_API_BASE_URL` and fall back to `CORE_API_BASE_URL` so the flip
 * is deploy-ordering, not a hard cutover. Until this landed, retiring
 * core-api would have silently disabled rate limiting (fail-open) on
 * every remaining apps/web + apps/public route.
 *
 * Public API is unchanged: callers still do
 *
 *   const result = await rateLimit(req, RATE_LIMITS.write);
 *   if (result) return result;
 *
 * and `result` is either `null` (proceed) or a fully-formed
 * `NextResponse(429)` with the post-Phase-4 envelope shape
 * `{ success: false, error: { message, code: 'RATE_LIMITED' }, requestId }`.
 *
 * Behavior matches the previous Firestore-direct implementation:
 *   - Per-bucket contention fails CLOSED (remote returns 429, we return 429).
 *   - Systemic Firestore errors on the remote fail OPEN (remote returns 200
 *     after the circuit there opens; we proceed).
 *   - Transport errors on this side (timeout / unreachable core-api) fail
 *     OPEN — apps/web stays available even if core-api is down. A local
 *     circuit breaker trips after 5 consecutive HTTP failures and skips
 *     the check for 30s, mirroring the previous Firestore-error path.
 *   - Missing base URL or `SYSTEM_AUTH_TOKEN` env var fails OPEN with a
 *     one-time error log — misconfig shouldn't 500 the app.
 *
 * Config required:
 *   - `VOXPOP_API_BASE_URL` (or `CORE_API_BASE_URL` fallback) — already
 *     used by the server-proxy HTTP client.
 *   - `SYSTEM_AUTH_TOKEN` — shared secret with the BFF. Same value the
 *     telephony service uses for its sibling-service calls. Set in
 *     apphosting.yaml and `.env.local` for dev.
 */

export interface RateLimitOptions {
    limit: number;
    windowMs: number;
    message?: string;
    /** Unused; retained for source-compatibility with pre-PR-F3b callsites. */
    statusCode?: number;
}

/**
 * Named rate limit presets.
 * Use these instead of inline config objects in route handlers.
 *
 * Matched 1:1 with `RATE_LIMITS` in `apps/core-api/src/middleware/rate-limit.ts`
 * — the values flow over the wire to the same check function, so they
 * must agree exactly.
 */
export const RATE_LIMITS = {
    /** For create/update operations (10 per 15 min) */
    write: { limit: 10, windowMs: 15 * 60 * 1000 } satisfies RateLimitOptions,
    /** For read/list operations (60 per min) */
    read: { limit: 60, windowMs: 60 * 1000 } satisfies RateLimitOptions,
    /** For auth-sensitive operations (5 per min) */
    auth: { limit: 5, windowMs: 60 * 1000 } satisfies RateLimitOptions,
    /** For uploads, deletes, and maintenance tasks (20 per hour) */
    hourly: { limit: 20, windowMs: 60 * 60 * 1000 } satisfies RateLimitOptions,
    /** For high-impact operations: org creation, AI generation (5 per hour) */
    sensitive: { limit: 5, windowMs: 60 * 60 * 1000 } satisfies RateLimitOptions,
    /** For frequent writes: session management, autosave (20 per min) */
    burst: { limit: 20, windowMs: 60 * 1000 } satisfies RateLimitOptions,
    /** For moderate operations: RSS imports (10 per min) */
    standard: { limit: 10, windowMs: 60 * 1000 } satisfies RateLimitOptions,
} as const;

/**
 * Extract the client IP from the request.
 *
 * On Cloud Run / App Hosting the load balancer sets X-Forwarded-For and
 * the rightmost entry added by the LB is the true client IP. We take the
 * *last* value (the one the trusted proxy appended) rather than the first
 * (which the client can forge).
 *
 * Loopback and private-range IPs are rejected so attackers can't claim
 * internal addresses to share a single rate-limit bucket. Logic mirrors
 * `apps/core-api/src/lib/client-ip.ts` exactly — the two functions read
 * the same header on the same load balancer and must agree on the bucket
 * key they produce.
 */
export function extractClientIp(req: NextRequest): string {
    const forwarded = req.headers.get('x-forwarded-for');
    if (!forwarded) return 'unknown';

    // Take the rightmost IP — the one added by the trusted reverse proxy.
    const parts = forwarded.split(',').map(s => s.trim()).filter(Boolean);
    const ip = parts[parts.length - 1] || 'unknown';

    // Reject private/loopback IPs to prevent bucket-sharing attacks
    if (
        ip === 'unknown' ||
        ip.startsWith('10.') ||
        ip.startsWith('192.168.') ||
        /^172\.(1[6-9]|2\d|3[0-1])\./.test(ip) ||
        ip === '127.0.0.1' ||
        ip === '::1' ||
        ip === 'localhost'
    ) {
        return 'unknown';
    }

    return ip;
}

// --- Local HTTP-failure circuit breaker ---
// Persists across requests within a Cloud Run instance. Trips after
// CIRCUIT_FAILURE_THRESHOLD consecutive HTTP transport failures (timeout,
// network unreachable, 5xx from core-api), then skips the check for
// CIRCUIT_COOLDOWN_MS. Resets on any successful HTTP response (including
// 429 — the remote is reachable, we're just over the limit).
let consecutiveFailures = 0;
let circuitOpenUntil = 0;
const CIRCUIT_FAILURE_THRESHOLD = 5;
const CIRCUIT_COOLDOWN_MS = 30_000;

/**
 * Bound the upstream call so a hung core-api can't add seconds to apps/web
 * latency. Typical end-to-end for the rate-limit check is 10–50ms; 1s
 * leaves 20× headroom over the typical case while keeping a single
 * upstream hang to ~1s of added latency before the local circuit
 * breaker takes over (5 failures × 1s = the breaker trips after ~5s
 * of degraded mode, then 30s of skipped checks).
 */
const HTTP_TIMEOUT_MS = 1_000;

/**
 * Rate-limit check. Returns a `NextResponse(429)` if limited, `null` if
 * allowed. See file header for behavior + failure semantics.
 *
 * `customKey` overrides the IP-derived key. Use it when rate-limiting by
 * uid rather than IP (e.g., authenticated routes via `protectedRoute`).
 */
export async function rateLimit(
    req: NextRequest,
    options: RateLimitOptions,
    customKey?: string,
): Promise<NextResponse | null> {
    // Local circuit breaker: HTTP transport keeps failing — skip the check.
    if (consecutiveFailures >= CIRCUIT_FAILURE_THRESHOLD) {
        if (Date.now() < circuitOpenUntil) {
            logger.warn('[RateLimit] Circuit open — skipping rate check');
            return null;
        }
        // Cooldown expired — allow one probe attempt
        consecutiveFailures = CIRCUIT_FAILURE_THRESHOLD - 1;
    }

    const ip = extractClientIp(req);
    const key = `ratelimit_${customKey || ip}`;

    // Strip a trailing slash so `${base}/api/v1/...` can't produce a
    // double slash (some proxies 404 on it). Matches session-management.ts.
    const base = (process.env.VOXPOP_API_BASE_URL ?? process.env.CORE_API_BASE_URL)?.replace(/\/$/, '');
    const systemToken = process.env.SYSTEM_AUTH_TOKEN;
    if (!base || !systemToken) {
        // Misconfig — fail OPEN so missing config doesn't 500 every request.
        // The repeated log is the alarm; the request still goes through.
        logger.error(
            '[RateLimit] VOXPOP_API_BASE_URL (or CORE_API_BASE_URL) or SYSTEM_AUTH_TOKEN not configured — failing open',
        );
        return null;
    }

    const requestId = req.headers.get('x-request-id') ?? '';

    let res: Response;
    try {
        res = await fetch(`${base}/api/v1/system/rate-limit/check`, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${systemToken}`,
                'Content-Type': 'application/json',
                'X-Request-ID': requestId,
            },
            body: JSON.stringify({
                key,
                limit: options.limit,
                windowMs: options.windowMs,
                message: options.message,
            }),
            signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
        });
    } catch (err) {
        // Transport-layer failure: timeout, DNS, refused, etc. Count toward
        // the local circuit breaker. Same posture as the previous Firestore
        // systemic-error path: fail OPEN so a core-api outage doesn't take
        // down apps/web.
        consecutiveFailures++;
        if (consecutiveFailures >= CIRCUIT_FAILURE_THRESHOLD) {
            circuitOpenUntil = Date.now() + CIRCUIT_COOLDOWN_MS;
            logger.error(
                { err },
                `[RateLimit] Circuit breaker opened after ${CIRCUIT_FAILURE_THRESHOLD} HTTP failures — cooling down ${CIRCUIT_COOLDOWN_MS / 1000}s`,
            );
        } else {
            logger.error({ err }, '[RateLimit] HTTP transport error — failing open');
        }
        return null;
    }

    // 429: caller is over the limit (or per-bucket contention upstream).
    // Got a real response → reset the local circuit breaker; the remote is
    // healthy, we're just blocked.
    if (res.status === 429) {
        consecutiveFailures = 0;
        return NextResponse.json(
            {
                success: false,
                error: {
                    message: options.message || 'Too many requests',
                    code: 'RATE_LIMITED',
                },
                requestId,
            },
            { status: 429 },
        );
    }

    // Other non-OK: 400 (programming error on our side), 401 (system-auth
    // misconfig), 5xx (core-api degraded). Fail OPEN — same posture as
    // transport errors. Count toward the circuit breaker.
    if (!res.ok) {
        consecutiveFailures++;
        if (consecutiveFailures >= CIRCUIT_FAILURE_THRESHOLD) {
            circuitOpenUntil = Date.now() + CIRCUIT_COOLDOWN_MS;
            logger.error(
                `[RateLimit] Circuit breaker opened after ${CIRCUIT_FAILURE_THRESHOLD} non-OK responses — cooling down ${CIRCUIT_COOLDOWN_MS / 1000}s. Last status: ${res.status}`,
            );
        } else {
            logger.error(`[RateLimit] core-api returned ${res.status} — failing open`);
        }
        return null;
    }

    // 200: allowed. Reset the circuit breaker.
    consecutiveFailures = 0;
    return null;
}
