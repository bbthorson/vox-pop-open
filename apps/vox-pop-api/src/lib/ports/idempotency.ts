/**
 * Port for the Idempotency-Key store.
 *
 * `lib/idempotency.ts` owns the *protocol* — which header is read, how a key is
 * derived from it, what a handler does with each answer. This interface is the
 * *storage* underneath, named so the storage can change without the protocol
 * moving.
 *
 * ## Why `claim`, and not `get` + `set`
 *
 * The single operation that matters here is not a read; it is **claiming a key**
 * — deciding, atomically against every other request holding the same key,
 * whether this caller proceeds, waits, or replays. Exposing `get`/`set` would
 * push that race back onto the caller and freeze today's answer to it
 * (`runTransaction`) into the protocol layer.
 *
 * It is also the operation whose *implementation* differs most across backends,
 * which is the whole reason for the seam:
 *
 *   - Firestore does it with a read-modify-write transaction.
 *   - Postgres does it in one statement — `INSERT … ON CONFLICT DO NOTHING
 *     RETURNING` (`specs/future/cloudflare-migration.md` § 5).
 *   - Workers KV cannot do it correctly at all without a Durable Object, which
 *     is a fact worth discovering from this interface rather than from a
 *     duplicate charge.
 *
 * Naming the claim means each of those is an implementation detail. Naming
 * `get`/`set` would mean only the first one is expressible.
 *
 * ## The expiry contract
 *
 * Two independent clocks, both enforced *inside* `claim` because both decide
 * the claim's outcome:
 *
 *   - `ttlMs` (24h) — how long a record is remembered at all. Past it, the key
 *     is as good as unseen and the claim succeeds fresh.
 *   - `processingTimeoutMs` (15m) — how long an unfinished attempt may hold the
 *     key. Past it the holder is presumed dead (a crash between claiming and
 *     completing, the one case `release` cannot cover) and the claim is taken
 *     over rather than refused for the rest of the TTL.
 *
 * Both arrive as arguments rather than living in the implementation: they are
 * policy, one copy of them, in `lib/idempotency.ts`. A backend with native
 * per-key expiry is welcome to also hand `ttlMs` to its own TTL — dropping a
 * record early is indistinguishable from never having seen the key, which is
 * exactly the fresh-claim outcome. It must not extend one.
 */

/**
 * A key's storage identity. Two parts, not one string, because the composition
 * is the backend's business: Firestore concatenates them into a doc id,
 * Postgres makes them a composite PK.
 *
 * `keyHash` is a digest, never the raw client-supplied header — hashing bounds
 * the length, makes the value path-safe whatever the client sent, and keeps the
 * raw key out of storage entirely. The caller derives it; see `docId` in
 * `lib/idempotency.ts` for why.
 */
export interface IdempotencyKey {
    uid: string;
    keyHash: string;
}

/** How long records live, and how long an unfinished attempt may hold one. */
export interface IdempotencyPolicy {
    ttlMs: number;
    processingTimeoutMs: number;
}

/**
 * The three answers a claim can produce.
 *
 * `claimed` — no live record (or a dead one, reclaimed): the caller owns the
 * key and must finish with `complete` or `release`.
 * `in-progress` — another live attempt holds it: the caller must not do the
 * work (the route turns this into a 409).
 * `replay` — the work already succeeded under this key: return the stored
 * response verbatim instead of doing it twice.
 */
export type IdempotencyClaim =
    | { outcome: 'claimed' }
    | { outcome: 'in-progress' }
    | { outcome: 'replay'; response: unknown };

export interface IdempotencyStore {
    /**
     * Atomically take, refuse, or replay the key. Concurrent calls for the same
     * key must yield exactly one `claimed`; the losers get `in-progress`.
     *
     * A successful claim records the attempt's start time — that is what
     * `processingTimeoutMs` is later measured against, so it must be the
     * store's own clock, not a value the caller can backdate.
     */
    claim(key: IdempotencyKey, policy: IdempotencyPolicy): Promise<IdempotencyClaim>;

    /**
     * Record the response a completed attempt should replay. It must round-trip
     * as arbitrary JSON, since it is an API envelope the route returns verbatim.
     *
     * `ttlMs` here sets the record's *storage-level* expiry — the backend's own
     * garbage collection — to `now + ttlMs`. That is deliberately not the same
     * clock as the replay window: `claim` measures the TTL from when the key was
     * claimed, so completing does **not** extend how long a response stays
     * replayable, it only stops the collector from taking the record before the
     * window is up. Preserved as-is from the pre-seam implementation; a backend
     * whose native expiry is its only clock must therefore not let this call
     * lengthen the replay window.
     */
    complete(key: IdempotencyKey, response: unknown, policy: { ttlMs: number }): Promise<void>;

    /**
     * Give up a claim without completing it, so the next attempt gets a fresh
     * `claimed` instead of `in-progress` for the rest of the TTL. Idempotent —
     * releasing an absent key is a no-op.
     */
    release(key: IdempotencyKey): Promise<void>;
}
