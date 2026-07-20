import { NextRequest, NextResponse } from 'next/server';
import logger from './logger';

/**
 * Rate-limit shim. Calls the sibling service's `POST
 * /api/v1/system/rate-limit/check` (system-auth, shared-secret bearer)
 * instead of touching Firestore directly via `firebase-admin`. PR-F3b
 * stage 1.
 *
 * Stream 4 F7 G2: the check endpoint moved off core-api onto the Vox Pop
 * BFF (which serves this route). The base is `VOXPOP_API_BASE_URL`; the
 * old `CORE_API_BASE_URL` fallback was retired in E2 when core-api was
 * deleted. If the base is unset the check fails OPEN (see below), so a
 * misconfigured deploy degrades to "no rate limiting", never to a 500.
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
    /**
     * Bucket discriminator — separates counters for presets that share a
     * client. Every preset MUST set this; see `bucketFor()` below.
     */
    bucket?: string;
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
    write: { bucket: 'write', limit: 10, windowMs: 15 * 60 * 1000 } satisfies RateLimitOptions,
    /** For read/list operations (60 per min) */
    read: { bucket: 'read', limit: 60, windowMs: 60 * 1000 } satisfies RateLimitOptions,
    /** For auth-sensitive operations (5 per min) */
    auth: { bucket: 'auth', limit: 5, windowMs: 60 * 1000 } satisfies RateLimitOptions,
    /** For uploads, deletes, and maintenance tasks (20 per hour) */
    hourly: { bucket: 'hourly', limit: 20, windowMs: 60 * 60 * 1000 } satisfies RateLimitOptions,
    /** For high-impact operations: org creation, AI generation (5 per hour) */
    sensitive: { bucket: 'sensitive', limit: 5, windowMs: 60 * 60 * 1000 } satisfies RateLimitOptions,
    /** For frequent writes: session management, autosave (20 per min) */
    burst: { bucket: 'burst', limit: 20, windowMs: 60 * 1000 } satisfies RateLimitOptions,
    /** For moderate operations: RSS imports (10 per min) */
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
 * Must stay identical to `bucketFor()` in
 * `apps/vox-pop-api/src/middleware/rate-limit.ts` — both sides write the same
 * `rate_limits` collection, so a divergence silently splits or merges buckets.
 */
export function bucketFor(options: RateLimitOptions): string {
    return options.bucket ?? `${options.limit}x${options.windowMs}`;
}

/**
 * Is this a well-formed IPv4 / IPv6 literal?
 *
 * Enforces `extractClientIp`'s contract: an address or `'unknown'`, never
 * arbitrary header text. Junk would otherwise reach the rate-limit key, and
 * the BFF's check endpoint rejects slash-bearing keys with a 400 — which this
 * shim books as a failure, tripping the circuit breaker and disabling rate
 * limiting for 30s. Collapsing to `'unknown'` keeps such requests in a real
 * (rate-limited) bucket instead.
 *
 * Mirrors `isIpLiteral` in `apps/vox-pop-api/src/lib/client-ip.ts`.
 */
function isIpLiteral(ip: string): boolean {
    if (/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(ip)) {
        return ip.split('.').every((octet) => Number(octet) <= 255);
    }
    return ip.includes(':') && /^[0-9a-f:]+$/.test(ip.toLowerCase());
}

/**
 * Extract the client IP from the request.
 *
 * On Cloud Run / App Hosting the load balancer sets X-Forwarded-For and
 * the rightmost entry added by the LB is the true client IP. We take the
 * *last* value (the one the trusted proxy appended) rather than the first
 * (which the client can forge).
 *
 * **Always returns an IPv4/IPv6 literal or `'unknown'`** — the value becomes a
 * Firestore doc-id segment, so arbitrary text must not survive to the key.
 *
 * ⚠️ **Known divergence from the BFF** (flagged 2026-07-16, not fixed here):
 * this takes the *rightmost* entry, i.e. 1 trusted hop.
 * `apps/vox-pop-api/src/lib/client-ip.ts` takes **2** hops
 * (`TRUSTED_PROXY_HOPS`) because the June 2026 H5 investigation measured the
 * App Hosting chain as `<client>, <GCLB>, <GFE>` — a 1-hop read there bucketed
 * every request on the stable GCLB IP. If apps/web sits behind the same
 * topology, this function has that same bug and these routes share one bucket.
 * Auditing that needs production XFF chains for *these* routes; see
 * `docs/tech-debt.md` § "Needs observation before it can be sized".
 */
export function extractClientIp(req: NextRequest): string {
    const forwarded = req.headers.get('x-forwarded-for');
    if (!forwarded) return 'unknown';

    // Take the rightmost IP — the one added by the trusted reverse proxy.
    const parts = forwarded.split(',').map(s => s.trim()).filter(Boolean);
    const ip = parts[parts.length - 1] || 'unknown';

    if (!isIpLiteral(ip)) return 'unknown';

    // Reject private/loopback IPs to prevent bucket-sharing attacks
    if (
        ip.startsWith('10.') ||
        ip.startsWith('192.168.') ||
        /^172\.(1[6-9]|2\d|3[0-1])\./.test(ip) ||
        ip.startsWith('127.') ||
        ip.startsWith('169.254.') ||
        ip.startsWith('0.') ||
        ip === '::1' ||
        ip.startsWith('fc') ||
        ip.startsWith('fd') ||
        /^fe[89ab]/.test(ip)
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
    const key = `ratelimit_${bucketFor(options)}_${customKey || ip}`;

    // Strip a trailing slash so `${base}/api/v1/...` can't produce a
    // double slash (some proxies 404 on it). Matches session-management.ts.
    const base = process.env.VOXPOP_API_BASE_URL?.replace(/\/$/, '');
    const systemToken = process.env.SYSTEM_AUTH_TOKEN;
    if (!base || !systemToken) {
        // Misconfig — fail OPEN so missing config doesn't 500 every request.
        // The repeated log is the alarm; the request still goes through.
        logger.error(
            '[RateLimit] VOXPOP_API_BASE_URL or SYSTEM_AUTH_TOKEN not configured — failing open',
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
