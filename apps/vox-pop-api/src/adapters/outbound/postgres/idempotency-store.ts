import { z } from 'zod';
import { getSql } from '../../../lib/neon.js';
import { parseRows, UidRowSchema } from '../../../lib/sql-rows.js';
import type {
    IdempotencyClaim,
    IdempotencyKey,
    IdempotencyPolicy,
    IdempotencyStore,
} from '../../../lib/ports/idempotency.js';

/**
 * Postgres-wired `IdempotencyStore` — the counterpart to
 * `adapters/outbound/firebase/idempotency-store.ts`.
 *
 * ## The claim is one statement, which is why the port names it
 *
 * `lib/ports/idempotency.ts` exposes `claim` rather than `get`/`set` precisely
 * because the atomic decision is the whole operation, and because it is the
 * part that differs most across backends. Firestore needed a read-modify-write
 * transaction. Here the insert *is* the decision:
 *
 *     INSERT … ON CONFLICT (uid, key_hash) DO UPDATE … WHERE <the holder is dead>
 *
 * A fresh key inserts. A key whose holder died — past the 24h TTL, or past the
 * 15m processing timeout — is taken over by the conditional update. A key held
 * by a live attempt matches neither, so the statement returns **no row**, and
 * that absence is the refusal.
 *
 * ## The follow-up read, and why it is not a race
 *
 * When the statement returns nothing, this reads the row to say *which* refusal
 * it is: another attempt in flight, or a completed response to replay. Two
 * round trips, but only on the uncommon path — a fresh claim is one.
 *
 * The decision is still atomic, because the only outcome that grants the key is
 * `claimed`, and that comes exclusively from a returned row. The follow-up can
 * never manufacture one. What it *can* observe is a concurrent `complete`
 * landing between the two statements, which turns an `in-progress` answer into
 * `replay` — a fresher answer to the same question, and the one the caller
 * would rather have.
 *
 * If the row vanishes between the statements (a `release`, or the sweep), that
 * reads as `claimed`. The next caller then re-claims a key nobody holds, which
 * is the correct outcome for a released key.
 *
 * ## Time comes from JS, not from `now()`
 *
 * Every other adapter in this directory stamps `now()` in SQL. These three
 * Phase 4 stores take the clock from the process instead, and the reason is the
 * port's executable contract: `lib/ports/idempotency.contract.ts` moves both of
 * these clocks with `vi.advanceTimersByTime`, which shifts `Date.now()` and has
 * no effect whatsoever on the database's `now()`. An implementation reading the
 * server clock would pass the TTL tests by never advancing.
 *
 * This does not weaken the port's rule that the claim's start time must be "the
 * store's own clock, not a value the caller can backdate" — the caller here is
 * `lib/idempotency.ts`, which supplies a policy and a key and never a
 * timestamp. The clock is still the store's; it just belongs to the process
 * rather than to the database. Against a 15-minute timeout and a 24-hour TTL,
 * inter-instance clock skew is not a quantity that matters.
 */

const ClaimRowSchema = z.object({
    status: z.string(),
    // jsonb: whatever `complete` stored, replayed verbatim.
    response: z.unknown(),
});

export const postgresIdempotencyStore: IdempotencyStore = {
    async claim(key: IdempotencyKey, policy: IdempotencyPolicy): Promise<IdempotencyClaim> {
        const maxAttempts = 3;
        for (let attempt = 0; attempt < maxAttempts; attempt++) {
            const now = new Date();
            const ttlCutoff = new Date(now.getTime() - policy.ttlMs);
            const staleCutoff = new Date(now.getTime() - policy.processingTimeoutMs);
            const expiresAt = new Date(now.getTime() + policy.ttlMs);

            const taken = parseRows(UidRowSchema, await getSql()`
                INSERT INTO idempotency_keys (uid, key_hash, status, response, claimed_at, expires_at)
                VALUES (${key.uid}, ${key.keyHash}, 'processing', NULL, ${now}, ${expiresAt})
                ON CONFLICT (uid, key_hash) DO UPDATE
                    SET status     = 'processing',
                        response   = NULL,
                        claimed_at = ${now},
                        expires_at = ${expiresAt}
                    WHERE
                        -- Past the TTL the record is as good as unseen, whatever it
                        -- says. Overwrite rather than read its stale status.
                        idempotency_keys.claimed_at <= ${ttlCutoff}
                        -- Or the holder crashed between claiming and finishing:
                        -- the one case a release cannot cover. Without takeover,
                        -- every retry 409s for the rest of the 24h TTL.
                        OR (
                            idempotency_keys.status = 'processing'
                            AND idempotency_keys.claimed_at <= ${staleCutoff}
                        )
                RETURNING uid
            `);

            if (taken.length > 0) return { outcome: 'claimed' };

            const rows = parseRows(ClaimRowSchema, await getSql()`
                SELECT status, response FROM idempotency_keys
                WHERE uid = ${key.uid} AND key_hash = ${key.keyHash}
            `);
            const row = rows[0];

            // Released or swept between INSERT and SELECT — retry the INSERT so
            // we actually hold a 'processing' row before returning 'claimed'.
            if (!row) continue;
            if (row.status === 'completed') return { outcome: 'replay', response: row.response };
            if (row.status === 'processing') return { outcome: 'in-progress' };

            // A live record with an unrecognised status: nothing to replay and
            // nothing holding the key. Let the caller proceed, matching the
            // Firestore binding — `complete` will finish the record either way.
            // This is why `status` carries no CHECK constraint.
            return { outcome: 'claimed' };
        }

        return { outcome: 'in-progress' };
    },

    async complete(key: IdempotencyKey, response: unknown, policy: { ttlMs: number }): Promise<void> {
        const now = new Date();
        const expiresAt = new Date(now.getTime() + policy.ttlMs);

        // Upserts, matching the Firestore binding's `set(…, {merge: true})`: if
        // the claim's row has been swept, recording the response still makes it
        // replayable, which is what the caller asked for.
        //
        // `claimed_at` is deliberately absent from the SET list. It is the clock
        // both of the port's windows are measured from, so moving it here would
        // silently extend how long a response stays replayable — the one thing
        // `complete`'s contract says it must not do.
        await getSql()`
            INSERT INTO idempotency_keys (uid, key_hash, status, response, claimed_at, expires_at)
            VALUES (${key.uid}, ${key.keyHash}, 'completed', ${JSON.stringify(response) ?? null}::jsonb,
                    ${now}, ${expiresAt})
            ON CONFLICT (uid, key_hash) DO UPDATE
                SET status     = 'completed',
                    response   = EXCLUDED.response,
                    expires_at = EXCLUDED.expires_at
        `;
    },

    async release(key: IdempotencyKey): Promise<void> {
        // Deleted outright rather than marked failed: the next claim then sees
        // no record and proceeds fresh, with no extra status for `claim` to
        // keep in sync. Deleting an absent key matches nothing, which is the
        // no-op the contract requires.
        await getSql()`
            DELETE FROM idempotency_keys WHERE uid = ${key.uid} AND key_hash = ${key.keyHash}
        `;
    },
};

/** Garbage collection for `lib/ttl-sweep.ts`. Expiry is enforced in `claim`. */
export async function deleteExpiredIdempotencyKeys(): Promise<number> {
    const rows: unknown[] = await getSql()`
        DELETE FROM idempotency_keys WHERE expires_at < now() RETURNING 1
    `;
    return rows.length;
}
