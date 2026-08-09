import type { z } from 'zod';
import type { OutboxRow } from '@/db';
import { PersonNotesPatchSchema } from '@/services/people-wire';
import {
    CRM_CLEAR_PAYLOAD,
    CrmNotesReadSchema,
    CrmNotesResponseSchema,
    mergeNotes,
    mergeTags,
} from './crm-wire';
import { classifyFailure, describeError, PayloadError, statusOf } from './failure';
import type { SyncDeps } from './ports';
import {
    ScreeningRowPayloadSchema,
    ScreeningRuleWireSchema,
    toRuleInput,
} from './screening-wire';

/**
 * The outbox flush — pushing queued offline edits to their canonical backend.
 *
 * **This module is pure**: everything it touches arrives through `SyncDeps`
 * (`ports.ts` explains why). `engine.ts` binds the real transport and stores.
 *
 * Routing follows the canonical-split table in spec § 3:
 *
 *   - `screening`      → BFF `/api/v1/users/me/screening` (POST / PATCH / DELETE)
 *   - `crm_enrichment` → BFF `POST /api/v1/people/{targetUid}/notes`
 *                        (NOT the bulk relationships endpoint the spec assumes —
 *                        see `crm-wire.ts` for what exists and what doesn't)
 *
 * Raw contacts are absent by design: the device is canonical for them, and the
 * only thing that ever leaves is a hashed number, via the `importContacts` RPC
 * rather than this queue (§ 7).
 *
 * ## How a pass ends
 *
 * Rows are attempted oldest-first, and a failure ends the pass in one of two
 * ways depending on `classifyFailure`:
 *
 *   - **permanent** — the row is marked failed (which spends one of its five
 *     attempts) and the pass CONTINUES to the next row. One malformed write must
 *     not hold up the queue behind it; that is the whole reason `MAX_ATTEMPTS`
 *     exists.
 *   - **transient** — the pass STOPS, with the row untouched. If we could not
 *     reach the server for this write we will not reach it for the next thirty
 *     either, and walking the rest of the queue to prove it would spend five
 *     attempts per row on a lift ride. `stalled` tells `scheduler.ts` to back
 *     off instead.
 */

export interface FlushResult {
    /** Rows that reached their backend and were dequeued. */
    flushed: number;
    /** Rows the server refused. Each spent one attempt. */
    failed: number;
    /** True when the pass stopped early because the backend was unreachable. */
    stalled: boolean;
}

export async function flushOutbox(deps: SyncDeps): Promise<FlushResult> {
    const rows = deps.outbox.pending();
    let flushed = 0;
    let failed = 0;

    /**
     * Local id → server id for rules re-keyed during THIS pass.
     *
     * `deps.screening.rekeyRule` rewrites the outbox in SQLite, but `rows` was
     * read before that happened, so a second queued edit to the same
     * offline-created rule still holds the local id in memory. Without this it
     * would PATCH the dead id, 404, POST a duplicate rule, and the user would
     * end up with two.
     */
    const rekeyed = new Map<string, string>();

    for (const row of rows) {
        try {
            switch (row.entity) {
                case 'screening':
                    await flushScreening(deps, row, rekeyed);
                    break;
                case 'crm_enrichment':
                    await flushCrmEnrichment(deps, row);
                    break;
                default:
                    // Unknown entity — a row from a build that queued something
                    // this one cannot route. Drop it so it can't wedge the queue.
                    deps.outbox.remove(row.id);
                    continue;
            }
            deps.outbox.remove(row.id);
            flushed += 1;
        } catch (err) {
            if (classifyFailure(err) === 'transient') {
                return { flushed, failed, stalled: true };
            }
            failed += 1;
            deps.outbox.markFailed(row.id, describeError(err));
        }
    }

    return { flushed, failed, stalled: false };
}

/**
 * Decode a queued payload, as `PayloadError` rather than whatever the failure
 * happened to throw.
 *
 * `JSON.parse` throws `SyntaxError`, which carries no HTTP status and would
 * therefore classify as *transient* — stopping the pass at that row on every
 * attempt and wedging every newer write behind a row that can never succeed.
 * Naming the failure is what routes it to the retry budget instead, and it
 * doubles as the `last_error` the stuck-writes screen shows, which is a good
 * deal more use than a Zod issue dump.
 */
function decodePayload<S extends z.ZodTypeAny>(schema: S, row: OutboxRow): z.infer<S> {
    let json: unknown;
    try {
        json = JSON.parse(row.payload);
    } catch {
        throw new PayloadError('This change could not be read back from the queue.');
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
        throw new PayloadError('This change was saved in a format this version cannot send.');
    }
    return parsed.data;
}

// ---------------------------------------------------------------------------
// Screening → BFF /api/v1/users/me/screening
// ---------------------------------------------------------------------------

function screeningPath(ruleId: string): string {
    return `/users/me/screening/${encodeURIComponent(ruleId)}`;
}

async function flushScreening(
    deps: SyncDeps,
    row: OutboxRow,
    rekeyed: Map<string, string>,
): Promise<void> {
    const ruleId = rekeyed.get(row.entity_id) ?? row.entity_id;

    if (row.op === 'delete') {
        try {
            await deps.transport.delete(screeningPath(ruleId));
        } catch (err) {
            // Already gone is the outcome we wanted. Also covers deleting a rule
            // that was created offline and never flushed — the id the server
            // never minted cannot be found, and does not need to be.
            if (statusOf(err) !== 404) throw err;
        }
        return;
    }

    const body = toRuleInput(decodePayload(ScreeningRowPayloadSchema, row));

    // PATCH first, POST on 404. The device mints rule ids locally (so the
    // optimistic cache row has a primary key the moment the user taps save),
    // which means an id is only real server-side once it has been flushed —
    // and nothing on the row records which of the two it is. Asking is one
    // extra request on a rule's first flush and zero on every one after.
    try {
        const updated = ScreeningRuleWireSchema.parse(
            await deps.transport.patch(screeningPath(ruleId), body),
        );
        // A PATCH cannot change the id, but parse the response anyway: it is a
        // wire boundary, and a 200 carrying something other than a rule means
        // we are not talking to the endpoint we think we are.
        if (updated.id !== ruleId) deps.screening.rekeyRule(ruleId, updated.id);
        return;
    } catch (err) {
        if (statusOf(err) !== 404) throw err;
    }

    const created = ScreeningRuleWireSchema.parse(
        await deps.transport.post('/users/me/screening', body),
    );
    if (created.id !== ruleId) {
        // The cache row, and any outbox rows still queued against the local id,
        // move onto the id the server minted. Do the in-memory remap too — see
        // the note on `rekeyed`.
        deps.screening.rekeyRule(ruleId, created.id);
        rekeyed.set(row.entity_id, created.id);
    }
}

// ---------------------------------------------------------------------------
// CRM enrichment → BFF POST /api/v1/people/{targetUid}/notes
// ---------------------------------------------------------------------------

async function flushCrmEnrichment(deps: SyncDeps, row: OutboxRow): Promise<void> {
    // `entity_id` is the target uid — the person the viewer is annotating. A
    // contact with no resolved uid has nothing to annotate server-side and
    // should never have been queued. `PayloadError` rather than a bare `Error`
    // so it is classified as permanent: an empty uid does not fill itself in,
    // and a plain error would read as "unreachable" and stall the pass here
    // forever.
    if (!row.entity_id) {
        throw new PayloadError('This change is not linked to a Vox Pop account.');
    }

    const path = `/people/${encodeURIComponent(row.entity_id)}/notes`;

    // `merge` is the promotion of a note written while this contact had no Vox
    // Pop account (see `OutboxOp`). It is the one write that must READ first:
    // `notes` is a whole-field overwrite, so posting the local text blind would
    // delete whatever the same account wrote about this person elsewhere — and
    // this is precisely the moment two independently-authored notes meet.
    //
    // Affordable because it fires once per contact, at resolution, rather than
    // per edit; the ordinary `upsert` path below stays a single POST.
    const body =
        row.op === 'merge'
            ? await mergedAnnotationsBody(deps, path, row)
            : row.op === 'delete'
              ? CRM_CLEAR_PAYLOAD
              : decodePayload(PersonNotesPatchSchema, row);

    CrmNotesResponseSchema.parse(await deps.transport.post(path, body));
}

async function mergedAnnotationsBody(
    deps: SyncDeps,
    path: string,
    row: OutboxRow,
): Promise<{ notes: string; tags: string[] }> {
    const local = decodePayload(PersonNotesPatchSchema, row);
    const existing = CrmNotesReadSchema.parse(await deps.transport.get(path));
    return {
        notes: mergeNotes(existing.notes, local.notes ?? ''),
        // A union, not a concatenation — see `mergeTags`. Both fields are named
        // even when one side is empty, because the merged value IS the answer
        // for both and omitting a field on a merge-write means "leave it", which
        // here would silently drop half the promotion.
        tags: mergeTags(existing.tags, local.tags ?? []),
    };
    // `displayName` is deliberately not sent: the device never authors it, so
    // the merge has no opinion and the merge-write leaves it alone.
}
