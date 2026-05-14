import { getAdminDb } from '@/lib/firebase/admin';
import * as admin from 'firebase-admin';
import { NextRequest, NextResponse } from 'next/server';
import logger from '../logger';

export interface RateLimitOptions {
    limit: number;
    windowMs: number;
    message?: string;
    statusCode?: number;
}

/**
 * Named rate limit presets.
 * Use these instead of inline config objects in route handlers.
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
 * the rightmost entry added by the LB is the true client IP.
 * We take the *last* value (the one the trusted proxy appended) rather
 * than the first (which the client can forge).
 *
 * Loopback and private-range IPs are rejected so attackers can't
 * claim internal addresses to share a single rate-limit bucket.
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

// --- Simple circuit breaker for Firestore-backed rate limiting ---
// If Firestore fails repeatedly, stop trying for a cooldown period
// to avoid cascading latency on every request.
let consecutiveFailures = 0;
let circuitOpenUntil = 0;
const CIRCUIT_FAILURE_THRESHOLD = 5;
const CIRCUIT_COOLDOWN_MS = 30_000; // 30 seconds

/**
 * Original rate limiter used by existing routes.
 * Returns a NextResponse (429) if limited, or null if allowed.
 */
export async function rateLimit(req: NextRequest, options: RateLimitOptions, customKey?: string) {
    // Circuit breaker: if Firestore has been failing, skip rate limiting entirely
    if (consecutiveFailures >= CIRCUIT_FAILURE_THRESHOLD) {
        if (Date.now() < circuitOpenUntil) {
            logger.warn('[RateLimit] Circuit open — skipping rate check');
            return null; // fail-open
        }
        // Cooldown expired — allow one probe attempt
        consecutiveFailures = CIRCUIT_FAILURE_THRESHOLD - 1;
    }

    const ip = extractClientIp(req);
    const key = `ratelimit_${customKey || ip}`;
    const db = getAdminDb();
    const docRef = db.collection('rate_limits').doc(key);
    const now = Date.now();

    try {
        const resetResponse = await db.runTransaction(async (t) => {
            const doc = await t.get(docRef);
            const data = doc.data();

            if (!doc.exists || now > data!.resetTime) {
                const resetTime = now + options.windowMs;
                // expiresAt: Firestore Timestamp for TTL policy auto-deletion.
                // Set to 1 hour after window closes — gives buffer for in-flight requests.
                const expiresAt = admin.firestore.Timestamp.fromMillis(resetTime + 60 * 60 * 1000);
                t.set(docRef, { count: 1, resetTime, expiresAt });
                return null;
            } else {
                if (data!.count >= options.limit) {
                    return true; // Limited
                }
                t.update(docRef, { count: data!.count + 1 });
                return null;
            }
        });

        // Success — reset circuit breaker
        consecutiveFailures = 0;

        if (resetResponse === true) {
            logger.warn(`[RateLimit] Key ${key} exceeded limit of ${options.limit}`);
            return NextResponse.json(
                { status: 'error', message: options.message || 'Too many requests' },
                { status: 429 }
            );
        }
    } catch (error: unknown) {
        // Discriminate per-bucket contention from systemic Firestore failure.
        // Mirrors the logic in apps/core-api/src/middleware/rate-limit.ts —
        // keep these two files in lockstep until apps/web is fully ported
        // off this limiter.
        //
        // Firestore grpc error codes:
        //   - ABORTED (10) / FAILED_PRECONDITION (9): per-bucket transaction
        //     contention. The Admin SDK already retried internally; if it
        //     bubbled up, many concurrent writers are hammering the SAME
        //     bucket — which is what rate limiting is for. Fail CLOSED (429).
        //   - Everything else: systemic. Count toward circuit breaker.
        //
        // Per-bucket contention does NOT increment the global failure counter:
        // one aggressive caller hammering their own bucket must not trip the
        // circuit and fail-open the limiter for everyone.
        const code = (error as { code?: number | string } | null)?.code;
        const isPerRequest = code === 10 || code === 'ABORTED' || code === 9 || code === 'FAILED_PRECONDITION';

        if (isPerRequest) {
            logger.warn(`[RateLimit] Transaction contention on ${key} — failing closed (429)`, error);
            return NextResponse.json(
                { status: 'error', message: options.message || 'Too many requests' },
                { status: 429 }
            );
        }

        consecutiveFailures++;
        if (consecutiveFailures >= CIRCUIT_FAILURE_THRESHOLD) {
            circuitOpenUntil = Date.now() + CIRCUIT_COOLDOWN_MS;
            logger.error(`[RateLimit] Circuit breaker opened after ${CIRCUIT_FAILURE_THRESHOLD} systemic failures — cooling down ${CIRCUIT_COOLDOWN_MS / 1000}s`, error);
        } else {
            logger.error('[RateLimit] Systemic Firestore error during rate check:', error);
        }
        // Fail-OPEN on systemic errors only — a Firestore outage shouldn't
        // take the whole API down.
    }

    return null;
}