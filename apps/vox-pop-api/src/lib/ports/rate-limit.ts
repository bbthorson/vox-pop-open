/**
 * Port for the rate-limit counter.
 *
 * `middleware/rate-limit.ts` owns the *policy* — which presets exist, how a key
 * is composed from a bucket and a client IP, the circuit breaker, and what a
 * blocked caller is told. This interface is the *storage* underneath, named so
 * the storage can change without the policy moving.
 *
 * ## Why this port arrived three waves after the others
 *
 * It did not exist. `pending-uploads.ts` and `idempotency.ts` were given ports
 * when `specs/future/cloudflare-migration.md` § 2 found them holding Firestore
 * directly from `lib/`; the rate limiter was doing the same thing from
 * `middleware/` and was not in that sweep. It is the last store in the BFF
 * without a seam, which is exactly why Phase 4 adds one before choosing a
 * backend rather than after.
 *
 * ## There are three implementations in this port's future, not two
 *
 * § 5 and § 11 both say this belongs in a **Durable Object** — an atomic
 * counter is what a DO is for, and § 11 calls a write-per-request against the
 * primary "a self-inflicted outage". That is the right end state and it is not
 * reachable yet: a DO is addressable only from inside a Worker, and the BFF is
 * on Cloud Run until Phase D.
 *
 * So Postgres is the interim binding, and the ordering is the whole reason.
 * Phase D adds the DO as a third implementation of this interface and deletes
 * nothing above it.
 *
 * ## The one operation, and why it is not `get` + `set`
 *
 * Same argument as `IdempotencyStore.claim`: the thing that matters is a single
 * atomic decision — *start a window, or count within it, or refuse* — made
 * against every other request on the same key. Splitting it into a read and a
 * write pushes that race onto the caller and freezes one backend's answer to it
 * into the policy layer.
 *
 * It is also the operation whose implementation differs most:
 *
 *   - Firestore needs a read-modify-write transaction, which is what produces
 *     the contention this port has to model below.
 *   - Postgres does it in one `INSERT … ON CONFLICT DO UPDATE`.
 *   - A Durable Object does it with no coordination at all, because it *is* the
 *     serialization point.
 *
 * ## Failure is part of the contract, because the two kinds mean opposite things
 *
 * This is the subtle half, and it was already load-bearing in the Firestore
 * implementation — it just had nowhere to live but a comment.
 *
 *   - **Contention on one bucket** — many concurrent writers on the same key —
 *     is not a malfunction. It is precisely the condition a rate limiter
 *     exists to catch, so it must fail **closed**. Throw
 *     {@link RateLimitContentionError}.
 *   - **Everything else** is the backend being unwell, and must fail **open**:
 *     a database outage should not take the whole API down. Throw anything
 *     else, and the caller's circuit breaker takes over.
 *
 * Getting this backwards is a silent hole: classify contention as systemic and
 * an attacker bypasses the limiter by hammering a single bucket hard enough to
 * trip the breaker for everyone. Only the implementation knows its own error
 * codes, so only the implementation can make this call — which is why the
 * distinction is a thrown type rather than a boolean the middleware guesses at.
 */

/**
 * Raised when the backend could not complete the check because too many callers
 * are contending for this exact key. The caller fails closed (429).
 *
 * Deliberately narrow: it means *this bucket is hot*, never *the store is
 * broken*. An implementation unsure which it has should not throw this.
 */
export class RateLimitContentionError extends Error {
    constructor(key: string, options?: { cause?: unknown }) {
        super(`Rate-limit bucket under contention: ${key}`);
        this.name = 'RateLimitContentionError';
        if (options?.cause !== undefined) this.cause = options.cause;
    }
}

export interface RateLimitStore {
    /**
     * Count one request against `key`, and say whether it may proceed.
     *
     * Atomically does exactly one of: open a fresh window (the key is unseen,
     * or its window has closed), increment within the open window, or report
     * that the window's allowance is spent. Concurrent calls must each be
     * counted exactly once — `limit` callers see `true` and the rest see
     * `false`.
     *
     * @param key      Opaque; composed by the caller as `ratelimit_<bucket>_<client>`.
     *                 Kept whole rather than split into parameters because
     *                 `packages/bff-client/rate-limit.ts` builds the identical
     *                 string for apps/web's requests, and two places composing
     *                 one key format is how buckets silently split or merge.
     * @param limit    Requests permitted per window.
     * @param windowMs Window length.
     *
     * @throws {RateLimitContentionError} This bucket is too hot to settle — fail closed.
     * @throws {Error} Anything else means the backend is unwell — fail open.
     */
    hit(key: string, limit: number, windowMs: number): Promise<boolean>;
}
