import { getDb, type OutboxRow } from '@/db';
import type { OutboxEntity, OutboxOp } from './ports';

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

// Declared in `ports.ts` so the pure half of the engine can name them without
// importing this module (which opens the DB). Re-exported here because this is
// where callers already look for them.
export type { OutboxEntity, OutboxOp };

/**
 * A write that has failed this many times is set aside: `pending()` stops
 * returning it so one permanently-failing row (a validation error, a malformed
 * payload) can't sit at the head of the queue and block every newer write behind
 * it forever. The row is retained (`last_error` set) for surfacing/manual retry,
 * not silently dropped.
 *
 * "Failed" means REJECTED, not unreachable — `sync/failure.ts` holds that
 * distinction, and it is what keeps a tunnel from retiring five writes.
 */
export const MAX_ATTEMPTS = 5;

/** Listeners notified after a write is queued — see {@link onEnqueue}. */
const enqueueListeners = new Set<() => void>();

/**
 * Subscribe to "a write was just queued".
 *
 * The post-mutation sync trigger, inverted. `scheduler.ts` needs to run a pass
 * after every local write, but having each service call the scheduler directly
 * would mean `services/screening.ts` → `scheduler` → `engine` →
 * `services/screening.ts`, a cycle Metro resolves by handing somebody a
 * half-initialized module. A listener here has no imports at all, so the
 * dependency only ever points one way — and every future writer gets the
 * trigger without having to remember it.
 *
 * Returns an unsubscribe.
 */
export function onEnqueue(listener: () => void): () => void {
    enqueueListeners.add(listener);
    return () => enqueueListeners.delete(listener);
}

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
    notifyEnqueued();
}

/**
 * Tell the subscribers a write landed.
 *
 * Called after the INSERT commits, so a listener that syncs synchronously still
 * sees the row it was told about. A throwing listener must not lose the write
 * that is already safely on disk.
 */
function notifyEnqueued(): void {
    for (const listener of enqueueListeners) {
        try {
            listener();
        } catch (err) {
            console.warn('[outbox] enqueue listener threw', err);
        }
    }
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
    // Outside the transaction, and on this path as well as `enqueue`'s: a
    // coalescing write is still a write, and the debounced autosaves that use
    // this are exactly the ones a trigger should not miss.
    notifyEnqueued();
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

/**
 * Every `entity_id` this category still has an unflushed write for — retired
 * rows INCLUDED.
 *
 * This is the pull's dirty-set. `pending()` deliberately hides retired rows so
 * they can't block the queue, but a retired row is still an edit the user made
 * and the server never accepted, so the pull must not overwrite the value it is
 * protecting. That is what gives the stuck-writes screen something true to say:
 * the local value stands until the user retries or discards it.
 */
export function unflushedEntityIds(entity: OutboxEntity): Set<string> {
    const { rows } = getDb().executeSync(
        `SELECT DISTINCT entity_id FROM outbox WHERE entity = ?`,
        [entity],
    );
    return new Set((rows ?? []).map((row) => String(row.entity_id)));
}

// ---------------------------------------------------------------------------
// Stuck writes — rows past MAX_ATTEMPTS.
//
// Retiring a row keeps the queue moving, but on its own it also makes the write
// invisible: the optimistic value is still on screen, the server never took it,
// and nothing anywhere says so. These three functions are what `app/sync.tsx`
// renders, and they are the difference between "set aside" and "silently lost".
// ---------------------------------------------------------------------------

/** Rows the engine has given up on, oldest first. */
export function stuck(limit = 100): OutboxRow[] {
    const { rows } = getDb().executeSync(
        `SELECT * FROM outbox WHERE attempts >= ? ORDER BY created_at ASC LIMIT ?`,
        [MAX_ATTEMPTS, limit],
    );
    return (rows ?? []) as unknown as OutboxRow[];
}

/**
 * Put a retired row back in the queue with a full budget.
 *
 * The realistic reason a write gets stuck is a server-side condition that has
 * since changed (a rule the user deleted on the web dashboard, a validation the
 * BFF has since relaxed), so a manual retry is worth offering before a discard.
 */
export function retry(id: number): void {
    getDb().executeSync(`UPDATE outbox SET attempts = 0, last_error = NULL WHERE id = ?`, [id]);
}

/**
 * Abandon a write for good.
 *
 * Note what this does NOT do: revert the local value. The optimistic write is
 * still in the mirror, and dropping the outbox row is what releases it — the
 * next pull stops treating it as protected and reconciles it against the server
 * like any other field. So "discard" means "stop trying, let the server win",
 * which is the outcome the user is actually choosing.
 */
export function discard(id: number): void {
    remove(id);
}
