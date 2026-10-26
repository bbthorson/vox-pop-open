import { z } from 'zod';
import { getSql } from '../../../lib/neon.js';
import { parseRows, sqlNumber } from '../../../lib/sql-rows.js';
import { RateLimitContentionError, type RateLimitStore } from '../../../lib/ports/rate-limit.js';

/**
 * Postgres-wired `RateLimitStore` — the counterpart to
 * `adapters/outbound/firebase/rate-limit-store.ts`.
 *
 * **Interim, and deliberately so.** `specs/future/cloudflare-migration.md` § 5
 * and § 11 both put this in a Durable Object, and they are right: an atomic
 * counter is what a DO is for, and § 11 calls a write-per-request against the
 * primary "a self-inflicted outage". A DO is only addressable from inside a
 * Worker, and the BFF is on Cloud Run until Phase D — while the clean break,
 * which is what makes Phase D possible, needs this off Firestore first. See the
 * port's header for the full ordering argument, and `0006`'s.
 *
 * The objection is about scale that does not exist here: one production user,
 * and the hottest preset is 60 requests a minute. Phase D adds the DO as a
 * third binding and this file goes away.
 *
 * ## The transaction disappears, and so does most of the contention
 *
 * Firestore needed a read-modify-write: read the doc, decide whether the window
 * had lapsed, then set or increment. That round trip is what produced the
 * ABORTED errors the Firebase binding has to classify. Here the window test
 * lives in the `SET` list, so the whole check is one statement and one round
 * trip — nothing to abort between a read and a write.
 *
 * `RateLimitContentionError` is still thrown, for `40001` (serialization
 * failure) and `40P01` (deadlock). Neither should occur for a single-statement
 * upsert under READ COMMITTED, and mapping them anyway costs nothing: if a
 * future isolation level or a wrapping transaction makes them reachable, the
 * behaviour has to be fail-closed, and discovering that from a 429 is better
 * than discovering it from a fail-open.
 *
 * ## `count` climbs past the limit, where Firestore's capped
 *
 * That version skipped the write once `count >= limit`. It was avoiding a
 * billable Firestore write, not expressing a rule. Here the row is written
 * regardless, so capping would need a third `CASE` arm and would make the
 * allow/deny expression ambiguous at exactly the boundary. The counter is
 * bounded by the window resetting, and it stays useful: how far past the limit
 * a blocked client has pushed is a thing worth being able to see.
 */

/** Postgres SQLSTATEs that mean "too many writers on this row", not "broken". */
const SERIALIZATION_FAILURE = '40001';
const DEADLOCK_DETECTED = '40P01';

function isContention(error: unknown): boolean {
    const code = (error as { code?: string } | null)?.code;
    return code === SERIALIZATION_FAILURE || code === DEADLOCK_DETECTED;
}

export const postgresRateLimitStore: RateLimitStore = {
    async hit(key: string, limit: number, windowMs: number): Promise<boolean> {
        // The clock comes from the process, not from `now()`, for the reason
        // spelled out in `idempotency-store.ts`: these Phase 4 stores are
        // exercised through ports whose tests move time with fake timers, which
        // the database's clock does not observe. Skew between instances is
        // irrelevant against windows measured in minutes.
        const now = new Date();
        const resetAt = new Date(now.getTime() + windowMs);
        // One hour past the window's close, matching the Firestore TTL field
        // this replaces — a buffer so an in-flight request cannot have its
        // counter collected out from under it.
        const expiresAt = new Date(resetAt.getTime() + 60 * 60 * 1000);

        try {
            const rows = parseRows(z.object({ count: sqlNumber }), await getSql()`
                INSERT INTO rate_limits (key, count, reset_at, expires_at)
                VALUES (${key}, 1, ${resetAt}, ${expiresAt})
                ON CONFLICT (key) DO UPDATE SET
                    -- A lapsed window restarts at 1 rather than continuing, so
                    -- the row is reused instead of needing to be collected
                    -- before the next request can be counted.
                    count      = CASE WHEN rate_limits.reset_at <= ${now}
                                      THEN 1 ELSE rate_limits.count + 1 END,
                    reset_at   = CASE WHEN rate_limits.reset_at <= ${now}
                                      THEN ${resetAt} ELSE rate_limits.reset_at END,
                    expires_at = CASE WHEN rate_limits.reset_at <= ${now}
                                      THEN ${expiresAt} ELSE rate_limits.expires_at END
                RETURNING count
            `);

            // `count` is this request's own position in the window, because the
            // increment and the read are one statement. Exactly `limit` callers
            // can see a value at or below it.
            return (rows[0]?.count ?? 1) <= limit;
        } catch (error) {
            if (isContention(error)) throw new RateLimitContentionError(key, { cause: error });
            throw error;
        }
    },
};

/**
 * Garbage collection for `lib/ttl-sweep.ts`.
 *
 * Keyed on `expires_at`, never `reset_at`: a window that has closed is
 * *reusable* — the next request through that key restarts it in place — so
 * collecting on the window would delete live rows for no benefit and add a
 * write. `expires_at` is an hour later precisely to keep those apart.
 */
export async function deleteExpiredRateLimits(): Promise<number> {
    const rows: unknown[] = await getSql()`
        DELETE FROM rate_limits WHERE expires_at < now() RETURNING 1
    `;
    return rows.length;
}
