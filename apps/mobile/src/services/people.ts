import { collapsePeopleByMergeMap, type MergedPerson } from '@vox-pop/shared/types/people';
import { getDb, type ContactRow, type CrmEnrichmentRow } from '@/db';
import { apiClient } from '@/lib/api-client';
import { flushOutbox } from '@/sync/engine';
import { enqueueLatest, hasPending } from '@/sync/outbox';
import * as contacts from './contacts';
import {
    applyNotesPatch,
    emptyPersonNotes,
    MergeMapSchema,
    PeopleListSchema,
    PersonNotesPatchSchema,
    PersonNotesSchema,
    serializeTags,
    toPersonNotes,
    type PersonNotes,
    type PersonNotesPatch,
} from './people-wire';

/**
 * People service — the Relationships tab's read/write path.
 *
 * Reads `GET /api/v1/people` (+ `/merge-map`) and the per-viewer CRM state at
 * `/people/{uid}/notes`; writes go through the local mirror and the outbox. See
 * `people-wire.ts` for the wire shapes, the device-contact join, and the record
 * of what happened to the local `contacts` table.
 *
 * ## The audience list is network-only; its CRM state is not
 *
 * There is no local table for the audience rollup, so a cold offline open of
 * this tab shows nothing (React Query's in-memory cache covers warm opens, and
 * `contacts` is still fully browsable offline on its own surface). That is not an
 * oversight: a `people` mirror needs a delta endpoint to reconcile against, and
 * `GET /people` recomputes the whole roster with no cursor and no `since` — spec
 * § 7 item 2 is the bulk list/delta endpoint that makes the pull efficient, and
 * it is not built. Mirroring against a full-roster GET would be a table whose
 * only reconciliation strategy is "replace everything", which is what the
 * in-memory cache already does for free.
 *
 * Notes/tags/label ARE mirrored (`crm_enrichment_mirror`), because they are the
 * part the device *writes*: an edit made offline has to survive being backgrounded
 * or it is data loss, and the outbox row alone would keep the write without
 * keeping what the user should see.
 */

// ── Reads ────────────────────────────────────────────────────────────────────

/**
 * The viewer's audience, with their merges applied.
 *
 * Both requests go out together: the merge map is a separate read (it is tier-2
 * app state the canonical projection stays ignorant of) but it is useless
 * without the list, and serializing them would double the tab's cold latency.
 *
 * A failed merge-map read is NOT fatal — the list renders un-collapsed, which
 * shows a merged person as two rows rather than showing nothing at all.
 */
export async function fetchPeople(): Promise<MergedPerson[]> {
    const [rawPeople, mergeMap] = await Promise.all([
        apiClient.getData<unknown>('/people'),
        fetchMergeMap(),
    ]);
    // Validate at the boundary — a wire change should fail here, loudly, not as
    // an undefined three components deep.
    const people = PeopleListSchema.parse(rawPeople ?? []);
    return collapsePeopleByMergeMap(people, mergeMap);
}

async function fetchMergeMap(): Promise<Record<string, string[]>> {
    try {
        return MergeMapSchema.parse((await apiClient.getData<unknown>('/people/merge-map')) ?? {});
    } catch (err) {
        console.warn('[people] merge map unavailable; rendering un-merged', err);
        return {};
    }
}

/**
 * The address book, for the device-name join.
 *
 * Includes the Attic on purpose: archiving a contact hides it from the
 * address-book list, but it must not un-name a caller — that would make
 * archiving look like it deleted something (the one thing the Attic promises it
 * never does). Two synchronous JSI reads rather than a new query in
 * `contacts.ts`, whose surface is the address book's own and shouldn't grow a
 * method for this screen's convenience.
 */
export function listContactsForJoin(): ContactRow[] {
    return [...contacts.listMain(), ...contacts.listAttic()];
}

/**
 * The viewer's notes/tags/label for a person.
 *
 * Refreshes the mirror on the way through — EXCEPT while a local write for this
 * person is still queued. Without that guard a read racing an unflushed write
 * would overwrite the user's text with the server's older copy, and the edit
 * would appear to have been silently discarded even though the outbox is still
 * holding it. Same rule as `inbox_cache`'s `local_dirty`, expressed with the
 * queue itself rather than a column: the whole record is one document with one
 * writer here, so "is anything pending for this uid" is precise enough.
 */
export async function fetchNotes(targetUid: string): Promise<PersonNotes> {
    const raw = await apiClient.getData<unknown>(
        `/people/${encodeURIComponent(targetUid)}/notes`,
    );
    const server = PersonNotesSchema.parse(raw ?? {});
    if (hasPending('crm_enrichment', targetUid)) {
        return readCachedNotes(targetUid) ?? server;
    }
    writeMirror(targetUid, server);
    return server;
}

/** The mirrored copy, for an instant/offline first paint. Null when never fetched. */
export function readCachedNotes(targetUid: string): PersonNotes | null {
    return toPersonNotes(readMirror(targetUid));
}

// ── Writes ───────────────────────────────────────────────────────────────────

/**
 * Queue a merge-write of the viewer's notes/tags/label.
 *
 * Local-first: the mirror is updated synchronously, the write is enqueued, and
 * the flush is *kicked* rather than awaited. So this resolves as soon as the edit
 * is durable on the device — which is the honest contract for an app that has to
 * work on the underground, and why the save indicators report "Saved" offline.
 * Delivery is the outbox's job from here; a row that cannot be delivered is
 * retried on the next flush and set aside after `MAX_ATTEMPTS`.
 *
 * It still rejects on a payload the server would refuse (over-long notes, too
 * many tags): that is a failure the user can act on, and queueing it would
 * bury a 400 behind five silent retries.
 */
export function queuePersonEnrichment(targetUid: string, patch: PersonNotesPatch): void {
    const validated = PersonNotesPatchSchema.parse(patch);
    const current = readCachedNotes(targetUid) ?? emptyPersonNotes();
    writeMirror(targetUid, applyNotesPatch(current, validated));
    // `enqueueLatest`, not `enqueue`: all three writers here are autosaves, so a
    // burst of typing must collapse to one queued write per field rather than one
    // per debounce. Patches carrying different fields never supersede each other.
    enqueueLatest('crm_enrichment', 'upsert', targetUid, validated);
    // Fire-and-forget: `flushOutbox` swallows per-row failures into the queue's
    // own attempt counter, and it de-duplicates concurrent runs, so a burst of
    // debounced saves does not become a burst of flushes.
    void flushOutbox();
}

/**
 * Declare `alternateUid` to be the same person as `primaryUid`, for this viewer.
 *
 * Not queued through the outbox, unlike the CRM fields: a merge changes which
 * rows the list *has*, and there is no local people table to apply it to
 * optimistically — so there is nothing to show for a queued merge, and the
 * honest thing is to require the network and report the failure. It is also the
 * one write here with no undo (the BFF exposes no un-merge), so a silent retry
 * days later would be the wrong behaviour anyway.
 */
export async function mergePerson(primaryUid: string, alternateUid: string): Promise<void> {
    await apiClient.postData<null>(`/people/${encodeURIComponent(primaryUid)}/merge`, {
        alternateUid,
    });
}

// ── crm_enrichment_mirror ────────────────────────────────────────────────────

function readMirror(targetUid: string): CrmEnrichmentRow | null {
    const { rows } = getDb().executeSync(
        `SELECT * FROM crm_enrichment_mirror WHERE target_uid = ? LIMIT 1`,
        [targetUid],
    );
    return (rows?.[0] as unknown as CrmEnrichmentRow) ?? null;
}

/**
 * Upsert the locally-editable third of the mirror.
 *
 * The server-owned columns (`lifecycle_status`, `relationship_score`,
 * `cadence_days`, `last_interaction_ts`) are deliberately absent from both the
 * INSERT and the UPDATE: nothing populates them yet — they arrive with the § 7
 * schema extension and the delta pull — and listing them here would quietly
 * blank whatever a future pull had written.
 */
function writeMirror(targetUid: string, notes: PersonNotes): void {
    getDb().executeSync(
        `INSERT INTO crm_enrichment_mirror (target_uid, notes, tags, display_name, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(target_uid) DO UPDATE SET
            notes = excluded.notes,
            tags = excluded.tags,
            display_name = excluded.display_name,
            updated_at = excluded.updated_at`,
        [targetUid, notes.notes, serializeTags(notes.tags), notes.displayName, Date.now()],
    );
}
