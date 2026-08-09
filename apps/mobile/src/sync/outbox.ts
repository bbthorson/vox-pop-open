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
 * Enqueue a write that REPLACES any queued write of the same shape.
 *
 * For fields edited by an autosave. A debounced notes field enqueues on every
 * typing burst, so a paragraph written on the underground leaves twenty rows that
 * all say the same thing less completely — and then twenty requests on reconnect,
 * nineteen of which are immediately overwritten by the twentieth.
 *
 * "Same shape" is deliberately narrow: same entity, same row, and the **same set
 * of payload keys**. A notes patch must not supersede a tags patch — the endpoint
 * these go to is a merge-write, so a patch that carries different fields is
 * carrying a different edit, and dropping it would lose it.
 *
 * Safe against a flush running concurrently: JS is single-threaded, so the delete
 * cannot interleave with a row's `remove()`, and if a superseded row is already
 * in flight then either it lands (and this row lands after it, saying the same
 * thing) or it fails (and this row still carries the value). Under merge-write
 * semantics both orders converge.
 */
export function enqueueLatest(
    entity: OutboxEntity,
    op: OutboxOp,
    entityId: string,
    payload: unknown,
): void {
    const db = getDb();
    const shape = payloadShape(payload);
    db.executeSync('BEGIN TRANSACTION');
    try {
        if (shape != null) {
            const { rows } = db.executeSync(
                `SELECT id, payload FROM outbox WHERE entity = ? AND op = ? AND entity_id = ?`,
                [entity, op, entityId],
            );
            for (const row of (rows ?? []) as unknown as { id: number; payload: string }[]) {
                if (payloadShape(parseJson(row.payload)) === shape) {
                    db.executeSync(`DELETE FROM outbox WHERE id = ?`, [row.id]);
                }
            }
        }
        db.executeSync(
            `INSERT INTO outbox (entity, op, entity_id, payload, created_at)
             VALUES (?, ?, ?, ?, ?)`,
            [entity, op, entityId, JSON.stringify(payload), Date.now()],
        );
        db.executeSync('COMMIT');
    } catch (err) {
        db.executeSync('ROLLBACK');
        throw err;
    }
}

/**
 * A payload's key set, as a comparable string. `null` for anything that is not a
 * plain object — which is the "don't supersede anything" answer, and the safe one:
 * a payload whose shape we can't reason about must not delete another write.
 */
function payloadShape(payload: unknown): string | null {
    if (payload == null || typeof payload !== 'object' || Array.isArray(payload)) return null;
    return Object.keys(payload).sort().join(',');
}

function parseJson(raw: string): unknown {
    try {
        return JSON.parse(raw);
    } catch {
        return null;
    }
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

/**
 * Is there an undelivered write for this entity row?
 *
 * Read before a refresh overwrites a local mirror: a response that left the
 * server before our write can arrive after it, and applying it would replace the
 * user's own text with the older copy while the queue is still holding the edit.
 *
 * Counts rows past `MAX_ATTEMPTS` too — a write that has been set aside is still
 * undelivered, and its value is still the one the user typed. That makes the
 * guard permanent for a genuinely stuck row, which is the safe direction: it
 * keeps showing what the user wrote rather than silently reverting it.
 */
export function hasPending(entity: OutboxEntity, entityId: string): boolean {
    const { rows } = getDb().executeSync(
        `SELECT 1 FROM outbox WHERE entity = ? AND entity_id = ? LIMIT 1`,
        [entity, entityId],
    );
    return (rows?.length ?? 0) > 0;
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
