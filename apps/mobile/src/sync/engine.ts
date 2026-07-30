import { markFailed, pending, remove } from './outbox';

/**
 * Sync engine (spec § 3) — skeleton.
 *
 * On connectivity the engine does two things, in order:
 *   1. FLUSH the outbox (push local offline edits to their canonical backend).
 *   2. PULL deltas (reconcile the device mirrors against the backend).
 *
 * Conflict resolution is PER-FIELD LAST-WRITE-WINS on `updated_at` — single-user
 * / multi-device is low-contention, so LWW is enough for MVP (spec § 13 tracks
 * revisiting this if contention ever appears). The relationships-service bulk
 * list/delta endpoint (spec § 7, item 2 — not yet built) is what makes the pull
 * efficient; until it lands, `pullDeltas` is a no-op stub.
 *
 * This module is deliberately a skeleton: the flush/pull bodies are landmarked
 * with the exact backend + endpoint each category reconciles against, per the
 * canonical-split table in spec § 3. Wiring is Phase 0/2 work — see spec § 10.
 */

export interface SyncResult {
    flushed: number;
    failed: number;
    pulled: number;
}

/** Full sync pass: flush the outbox, then pull deltas. Safe to call repeatedly. */
export async function sync(): Promise<SyncResult> {
    const { flushed, failed } = await flushOutbox();
    const pulled = await pullDeltas();
    return { flushed, failed, pulled };
}

/**
 * Push queued offline edits to their canonical backend.
 *
 * Routing (spec § 3 canonical-split table):
 *   - entity 'crm_enrichment' → relationships service
 *     (POST enrichments/people/items/{viewerUid}_{targetUid})
 *   - entity 'screening'      → BFF (PUT/DELETE /api/v1/users/me/screening)
 */
async function flushOutbox(): Promise<{ flushed: number; failed: number }> {
    const rows = pending();
    // Stub: every case below throws today, so nothing increments this yet. Phase 8
    // writes the real flush bodies and the `flushed += 1` that goes with them.
    // ESLint reports unused disable directives, so the line below removes itself
    // the moment that lands.
    // eslint-disable-next-line prefer-const
    let flushed = 0;
    let failed = 0;

    for (const row of rows) {
        try {
            switch (row.entity) {
                case 'crm_enrichment':
                    // TODO(phase-2): POST to relationships service; on 2xx remove(row.id).
                    // Payload is the field delta; server does per-field LWW on updated_at.
                    throw new NotWiredError('crm_enrichment flush');
                case 'screening':
                    // TODO(phase-1): PUT/DELETE /api/v1/users/me/screening via api-client.
                    throw new NotWiredError('screening flush');
                default:
                    // Unknown entity — drop it so it can't wedge the queue.
                    remove(row.id);
                    continue;
            }
        } catch (err) {
            failed += 1;
            markFailed(row.id, err instanceof Error ? err.message : String(err));
        }
    }

    return { flushed, failed };
}

/**
 * Pull backend deltas into the device mirrors and reconcile per-field LWW.
 *
 * Sources (spec § 3):
 *   - crm_enrichment_mirror ← relationships service bulk list/delta (§ 7 item 2)
 *   - screening_cache       ← BFF GET /api/v1/users/me/screening
 *   - inbox_cache           ← BFF inbox reads (Antiphony replies + app-enrichment)
 */
async function pullDeltas(): Promise<number> {
    // TODO(phase-0/2): fetch deltas since last cursor, upsert into mirrors with
    // per-field LWW on updated_at. Returns rows reconciled.
    return 0;
}

/** Thrown by the not-yet-wired flush branches so the row is retried, not dropped. */
class NotWiredError extends Error {
    constructor(what: string) {
        super(`sync: ${what} not wired yet`);
        this.name = 'NotWiredError';
    }
}
