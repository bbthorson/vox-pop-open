import { createHash } from 'node:crypto';
import type { Context } from 'hono';
import { idempotencyStore } from './ports/bindings.js';
import type { IdempotencyKey, IdempotencyPolicy } from './ports/idempotency.js';

/**
 * Idempotency-Key support for write endpoints. Ported verbatim from the
 * deleted `apps/core-api` (Stream 4 E2), where it backed `POST /api/v1/posts`,
 * plus `failIdempotency` below.
 *
 * Flow:
 *   1. Handler calls `checkIdempotency(c, uid)`.
 *      - returns `{ cached: <response> }` → handler returns that directly (200)
 *      - returns `null` → proceed, the key is marked `processing`
 *      - throws `IdempotencyInProgressError` → two concurrent requests;
 *        handler returns 409
 *   2. Handler performs the work.
 *   3a. On success: handler calls `saveIdempotencyResult(c, uid, body)` before responding.
 *   3b. On failure: handler calls `failIdempotency(c, uid)` so a legitimate
 *       retry isn't stuck 409-ing against a `processing` record for the rest
 *       of the TTL window.
 *   3c. On a crash `failIdempotency` never gets to run for: a `processing`
 *       record older than `PROCESSING_TIMEOUT_MS` (15 min) is treated as
 *       stale and the retry proceeds instead of 409ing for the rest of the
 *       24h TTL.
 *
 * Storage: an `IdempotencyStore` (`lib/ports/idempotency.ts`), bound in
 * `lib/ports/bindings.ts` to Firestore `idempotency_keys/{uid}_{sha256(key)}`
 * with `{status, response, createdAt, completedAt, expiresAt}`. 24h TTL.
 *
 * What stays in this module is the protocol above: which header is read, how a
 * key is derived from it, and which of the store's three answers becomes a 409,
 * a replay, or a green light. What the store owns is the atomic claim and the
 * two clocks below — see the port for why the claim, not a read and a write, is
 * the operation named there.
 *
 * The key is namespaced by `uid` so that two different callers sending the
 * same raw key value get independent idempotency records. Without this, the
 * first user's cached response could be returned to a second user (resource-id
 * leak), or a second user could pre-register a key and force a spurious 409
 * for the first user (write denial).
 *
 * The header is read case-insensitively. `null` return when no header — the
 * caller proceeds without any idempotency behavior (matches apps/web).
 */

const TTL_MS = 24 * 60 * 60 * 1000;
/**
 * A `processing` record older than this is treated as stale and the retry is
 * allowed to proceed, rather than 409ing for the rest of the 24h TTL. Covers
 * the case `failIdempotency` can't: a hard crash or unhandled exception
 * between `checkIdempotency` marking `processing` and the handler reaching
 * either `saveIdempotencyResult` or a caught-error `failIdempotency` call —
 * `failIdempotency` only runs on handled failure paths, not a dead process.
 */
const PROCESSING_TIMEOUT_MS = 15 * 60 * 1000;

/**
 * Both clocks, in one place, passed to the store on every call rather than
 * configured into it — so a backend swap cannot quietly change how long a key
 * is remembered or how long a dead attempt holds one.
 */
const POLICY: IdempotencyPolicy = {
    ttlMs: TTL_MS,
    processingTimeoutMs: PROCESSING_TIMEOUT_MS,
};

export class IdempotencyInProgressError extends Error {
    constructor() {
        super('Request already in progress');
        this.name = 'IdempotencyInProgressError';
    }
}

function readKey(c: Context): string | null {
    const header = c.req.header('idempotency-key');
    if (!header || !header.trim()) return null;
    return header.trim();
}

/**
 * Build the store's key from the uid and the raw client key.
 *
 * The key is client-supplied, so it can contain anything — including `/`
 * (which Firestore interprets as a path separator, writing the doc into a
 * subcollection / failing the read) or `.`/`..` (reserved doc IDs). Hashing
 * the key to fixed-length hex makes it path-safe and bounded regardless of
 * input, and SHA-256 keeps it collision-resistant. Hashing here rather than in
 * the store also means the raw header never reaches any backend.
 *
 * The `uid` stays a separate, readable component: it namespaces the key
 * per-caller (so the same raw key from two users never collides), and how the
 * two halves are combined into an id is the store's business — Firestore
 * concatenates them, Postgres would make them a composite PK.
 */
function storeKey(c: Context, uid: string, key: string): IdempotencyKey {
    // Scope by method + path as well as uid so reusing the same client key
    // across different endpoints (e.g. POST /api/v1/prompts vs POST /api/v1/replies)
    // cannot replay a cached response from the wrong route.
    const scoped = `${c.req.method}:${c.req.path}:${key}`;
    return { uid, keyHash: createHash('sha256').update(scoped).digest('hex') };
}

export async function checkIdempotency(
    c: Context,
    uid: string,
): Promise<{ cached: unknown } | null> {
    const key = readKey(c);
    if (!key) return null;

    const claim = await idempotencyStore.claim(storeKey(c, uid, key), POLICY);

    // Another live attempt holds the key — the handler must not do the work
    // twice. Routes turn this into a 409.
    if (claim.outcome === 'in-progress') throw new IdempotencyInProgressError();

    // The work already succeeded under this key; replay it verbatim.
    if (claim.outcome === 'replay') return { cached: claim.response };

    // Claimed: proceed, and finish with `saveIdempotencyResult` or
    // `failIdempotency` so the claim is never left dangling.
    return null;
}

export async function saveIdempotencyResult(c: Context, uid: string, body: unknown): Promise<void> {
    const key = readKey(c);
    if (!key) return;

    await idempotencyStore.complete(storeKey(c, uid, key), body, POLICY);
}

/**
 * Clear a `processing` idempotency record after the handler fails partway
 * through (e.g. the Antiphony write itself errors). Without this, a
 * `checkIdempotency` call marks the key `processing` and — if the handler
 * then throws instead of reaching `saveIdempotencyResult` — that record sits
 * `processing` for the rest of the 24h TTL, so every legitimate retry (e.g.
 * telephony retrying over a flaky link) gets a spurious 409 instead of a real
 * second attempt. The store releases the claim by deleting the record rather
 * than writing a `failed` status, so the next claim sees nothing and starts
 * fresh — simplest correct behavior, no extra status to keep in sync with the
 * claim's read side.
 */
export async function failIdempotency(c: Context, uid: string): Promise<void> {
    const key = readKey(c);
    if (!key) return;

    await idempotencyStore.release(storeKey(c, uid, key));
}
