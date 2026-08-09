import { apiClient } from '@/lib/api-client';
import { PersonNotesPatchSchema } from '@/services/people-wire';
import { markFailed, pending, remove } from './outbox';

/**
 * Sync engine (spec § 3).
 *
 * On connectivity the engine does two things, in order:
 *   1. FLUSH the outbox (push local offline edits to their canonical backend).
 *   2. PULL deltas (reconcile the device mirrors against the backend).
 *
 * Conflict resolution is PER-FIELD LAST-WRITE-WINS on `updated_at` — single-user
 * / multi-device is low-contention, so LWW is enough for MVP (spec § 13 tracks
 * revisiting this if contention ever appears). The bulk list/delta endpoint
 * (spec § 7, item 2 — not yet built) is what makes the pull efficient; until it
 * lands, `pullDeltas` is a no-op stub.
 *
 * **Flush status.** `crm_enrichment` is wired (it landed with the Relationships
 * tab — that screen's notes/tags/label are the only writer the outbox has).
 * `screening` still throws, so its rows queue and retry; the branch is
 * landmarked with the endpoint it reconciles against, per the canonical-split
 * table in spec § 3.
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
 * Guard against concurrent flushes.
 *
 * Every enqueue kicks a flush, and the CRM writes arrive in debounced bursts (a
 * notes autosave, then the tag it was typed next to). Two overlapping passes
 * would read the same `pending()` rows and POST each one twice — harmless
 * against a merge-write endpoint, but it doubles the requests and races
 * `remove()` against `markFailed()` for the same row. A concurrent call resolves
 * to zero-work rather than queueing another pass: the running flush re-reads the
 * queue itself, so anything enqueued while it works is already covered.
 */
let inFlight: Promise<{ flushed: number; failed: number }> | null = null;

/**
 * Push queued offline edits to their canonical backend.
 *
 * Routing (spec § 3 canonical-split table):
 *   - entity 'crm_enrichment' → BFF `POST /api/v1/people/{targetUid}/notes`
 *     (merge-write; absorbed from the standalone relationships service)
 *   - entity 'screening'      → BFF `PUT/DELETE /api/v1/users/me/screening`
 */
export function flushOutbox(): Promise<{ flushed: number; failed: number }> {
    if (inFlight) return inFlight;
    inFlight = runFlush().finally(() => {
        inFlight = null;
    });
    return inFlight;
}

async function runFlush(): Promise<{ flushed: number; failed: number }> {
    const rows = pending();
    let flushed = 0;
    let failed = 0;

    for (const row of rows) {
        try {
            switch (row.entity) {
                case 'crm_enrichment':
                    await pushPersonEnrichment(row.entity_id, row.payload);
                    remove(row.id);
                    flushed += 1;
                    continue;
                case 'screening':
                    // TODO(phase-1): PUT/DELETE /api/v1/users/me/screening via api-client.
                    throw new NotWiredError('screening flush');
                default:
                    // Unknown entity — drop it so it can't wedge the queue.
                    remove(row.id);
                    continue;
            }
        } catch (err) {
            // A payload this build cannot express can never succeed, so it is
            // dropped rather than retried to the attempt cap: keeping it would
            // mean `hasPending` shadows the server's copy of that person's notes
            // forever (see the outbox's note on the guard).
            if (err instanceof UnsendableError) {
                console.error('[sync] dropping unsendable outbox row', row.id, err.message);
                remove(row.id);
                continue;
            }
            failed += 1;
            markFailed(row.id, err instanceof Error ? err.message : String(err));
        }
    }

    return { flushed, failed };
}

/**
 * Deliver one queued person-enrichment write.
 *
 * The payload has been through `JSON.stringify` and a SQLite column since it was
 * validated, so it is re-validated here — this is a boundary like any other, and
 * the alternative is POSTing whatever the column happens to hold. A payload that
 * fails is unsendable rather than retryable: the server would answer 400 five
 * times and then the row would sit in the queue forever.
 *
 * The endpoint is a merge-write, which is what makes a queued write safe to
 * deliver late: it touches only the fields it carries, so a notes edit flushed
 * after a tag edit cannot revert the tags.
 */
async function pushPersonEnrichment(targetUid: string, rawPayload: string): Promise<void> {
    let parsed: unknown;
    try {
        parsed = JSON.parse(rawPayload);
    } catch {
        throw new UnsendableError('person-enrichment payload is not valid JSON');
    }
    const patch = PersonNotesPatchSchema.safeParse(parsed);
    if (!patch.success) {
        throw new UnsendableError(`person-enrichment payload rejected: ${patch.error.message}`);
    }
    await apiClient.postData<null>(
        `/people/${encodeURIComponent(targetUid)}/notes`,
        patch.data,
    );
}

/**
 * Pull backend deltas into the device mirrors and reconcile per-field LWW.
 *
 * Sources (spec § 3):
 *   - crm_enrichment_mirror ← BFF bulk list/delta over `/people/*` (§ 7 item 2).
 *     Until it exists the mirror is filled opportunistically, one person at a
 *     time, by `people.fetchNotes()` when a detail screen opens.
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

/** Thrown when a queued payload can never be delivered, so retrying is pointless. */
class UnsendableError extends Error {
    constructor(message: string) {
        super(`sync: ${message}`);
        this.name = 'UnsendableError';
    }
}
