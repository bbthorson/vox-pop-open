import { getDb, type OutboxRow } from '@/db';

/**
 * Outbox — the write-behind queue for offline edits (spec § 3, "Sync engine").
 *
 * Every user write that must reach a backend goes through here first: we apply
 * it to the local mirror immediately (optimistic UI) and enqueue a row so the
 * sync engine can flush it on connectivity. This keeps the app fully usable
 * offline; the network is a background reconciliation, never a blocking call.
 *
 * Only mirror/cache categories are enqueued — `crm_enrichment` (canonical:
 * relationships service) and `screening` (canonical: BFF). Raw `contacts` are
 * device-canonical and never pushed (their raw PII is never canonical
 * server-side, spec § 7); only their hashed numbers reach the discovery
 * directory, via the dedicated importContacts RPC, not the outbox.
 */

export type OutboxEntity = 'crm_enrichment' | 'screening';
export type OutboxOp = 'upsert' | 'delete';

/**
 * A write that has failed this many times is set aside: `pending()` stops
 * returning it so one permanently-failing row (a validation error, a malformed
 * payload) can't sit at the head of the queue and block every newer write behind
 * it forever. The row is retained (`last_error` set) for surfacing/manual retry,
 * not silently dropped.
 */
const MAX_ATTEMPTS = 5;

/** Enqueue a pending write. Caller is expected to have already applied it locally. */
export function enqueue(
    entity: OutboxEntity,
    op: OutboxOp,
    entityId: string,
    payload: unknown,
): void {
    const db = getDb();
    db.executeSync(
        `INSERT INTO outbox (entity, op, entity_id, payload, created_at)
         VALUES (?, ?, ?, ?, ?)`,
        [entity, op, entityId, JSON.stringify(payload), Date.now()],
    );
}

/**
 * Oldest-first pending writes, capped by `limit` and excluding rows that have
 * already failed `MAX_ATTEMPTS` times (so a stuck write can't wedge the queue —
 * see the constant's note).
 */
export function pending(limit = 100): OutboxRow[] {
    const db = getDb();
    const { rows } = db.executeSync(
        `SELECT * FROM outbox WHERE attempts < ? ORDER BY created_at ASC LIMIT ?`,
        [MAX_ATTEMPTS, limit],
    );
    return (rows ?? []) as unknown as OutboxRow[];
}

/** Remove a successfully-flushed row. */
export function remove(id: number): void {
    getDb().executeSync(`DELETE FROM outbox WHERE id = ?`, [id]);
}

/** Record a failed attempt (for backoff / surfacing stuck writes). */
export function markFailed(id: number, error: string): void {
    getDb().executeSync(
        `UPDATE outbox SET attempts = attempts + 1, last_error = ? WHERE id = ?`,
        [error, id],
    );
}
