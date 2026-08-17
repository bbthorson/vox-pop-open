import { getAdmin, getAdminDb } from '../../../lib/firebase-admin.js';
import { RateLimitContentionError, type RateLimitStore } from '../../../lib/ports/rate-limit.js';

/**
 * Firestore-wired `RateLimitStore`.
 *
 * Extracted from `middleware/rate-limit.ts` unchanged — same `rate_limits`
 * collection, same doc shape, same branch order, same error classification — so
 * the counters this reads are the counters that middleware has always written.
 * apps/web's shim counts against the same collection by delegating to
 * `/system/rate-limit/check` rather than touching Firestore itself.
 *
 * What stayed behind in the middleware is everything that is not storage: the
 * presets, IP extraction, key composition, the circuit breaker, and the 429.
 *
 * ## The error classification is the interesting part
 *
 * It moved here rather than staying in the middleware because it is entirely
 * about *Firestore's* error codes, and the port's contract says only the
 * implementation can make that call. The gRPC codes:
 *
 *   - **ABORTED (10)** and **FAILED_PRECONDITION (9)** — transaction conflict
 *     on this document. The Admin SDK already retried internally before this
 *     surfaced, so reaching here means many concurrent writers on the *same*
 *     bucket, which is what the rate limit is for. `RateLimitContentionError`,
 *     and the caller fails closed.
 *   - **DEADLINE_EXCEEDED (4)** — ambiguous: could be systemic, could be a
 *     contention timeout. Treated as systemic, because it is rare enough that
 *     tolerating it silently is worse than the occasional fail-open.
 *   - **Everything else** (UNAVAILABLE, INTERNAL, UNAUTHENTICATED, …) — the
 *     backend is unwell. Rethrown as-is; the caller fails open.
 *
 * The trade-off in the first bullet is unchanged and worth restating: a
 * legitimate burst from a shared-NAT IP gets 429s under contention. That is
 * acceptable — those callers *are* exceeding the per-IP rate — and the
 * alternative lets an attacker bypass the limiter by hammering one bucket.
 *
 * `code` is read structurally rather than by importing the error type, because
 * the Admin SDK does not export its error hierarchy.
 */
function isContention(error: unknown): boolean {
    const code = (error as { code?: number | string } | null)?.code;
    return code === 10 || code === 'ABORTED' || code === 9 || code === 'FAILED_PRECONDITION';
}

export const firebaseRateLimitStore: RateLimitStore = {
    async hit(key: string, limit: number, windowMs: number): Promise<boolean> {
        const db = getAdminDb();
        const admin = getAdmin();
        const docRef = db.collection('rate_limits').doc(key);
        const now = Date.now();

        try {
            const isLimited = await db.runTransaction(async (t) => {
                const doc = await t.get(docRef);
                const data = doc.data();

                if (!doc.exists || (data && now > data.resetTime)) {
                    const resetTime = now + windowMs;
                    // Firestore Timestamp for TTL auto-deletion, one hour after
                    // the window closes — a buffer for in-flight requests.
                    const expiresAt = admin.firestore.Timestamp.fromMillis(resetTime + 60 * 60 * 1000);
                    t.set(docRef, { count: 1, resetTime, expiresAt });
                    return false;
                }
                if (data && data.count >= limit) {
                    return true;
                }
                t.update(docRef, { count: (data?.count ?? 0) + 1 });
                return false;
            });

            return !isLimited;
        } catch (error) {
            if (isContention(error)) throw new RateLimitContentionError(key, { cause: error });
            throw error;
        }
    },
};
