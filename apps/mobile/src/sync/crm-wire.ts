import { z } from 'zod';

/**
 * The CRM-enrichment wire contract — pure.
 *
 * ## What the spec assumed, and what actually exists
 *
 * `specs/future/mobile-app.md` § 3 routes `crm_enrichment` flushes at "the
 * relationships service (`POST enrichments/people/items/{viewerUid}_{targetUid}`)",
 * and § 7 item 2 lists a **bulk list/delta endpoint** as the thing that makes
 * the device pull efficient. Neither is reachable:
 *
 *   - `apps/relationships` was never deployed; its four routes folded into the
 *     BFF on 2026-07-25 under `/api/v1/people/*` (see the header of
 *     `apps/vox-pop-api/src/adapters/inbound/rest/people.ts`). The Firestore
 *     path in the spec is the storage layout behind them, not an endpoint.
 *   - The bulk endpoint is still unbuilt. `openapi.json` carries exactly five
 *     People routes: `GET /people`, `GET /people/merge-map`,
 *     `GET|POST /people/{targetUid}/notes`, `POST /people/{targetUid}/merge`.
 *
 * So the flush goes to **`POST /api/v1/people/{targetUid}/notes`**, one request
 * per changed person, and there is **no `crm_enrichment_mirror` pull at all** —
 * pulling it today would mean a GET per mirrored contact, which is the N+1 the
 * bulk endpoint exists to prevent. The mirror stays write-through until § 7
 * item 2 lands. `pull.ts` says the same thing at the point where that pull
 * would go.
 *
 * ## What that costs
 *
 * `POST /{targetUid}/notes` is a **merge-write**: omitted keys are left alone,
 * which is exactly the semantics an outbox delta wants, so the field-level part
 * of the spec's design survives intact. What it does not carry is the § 7 item 1
 * schema extension — `lifecycleStatus`, `relationshipScore`, `cadenceDays`,
 * `lastInteractionTs` are not on `PersonNotesUpdateSchema` and the endpoint
 * would reject them. That is no loss for the three server-owned ones (the
 * device only ever mirrors those), but `lifecycle_status` — the Attic — is a
 * device-authored field with nowhere to go, so archiving a contact stays local
 * to the handset until the schema extension ships.
 */

/**
 * The payload contract for a queued `crm_enrichment` write is
 * `PersonNotesPatchSchema` in `services/people-wire.ts`, NOT a copy here.
 *
 * That schema is the Relationships tab's own enqueue contract, so a second
 * mirror of `PersonNotesUpdateSchema` in this file would be a third statement
 * of the same bounds and the one most likely to drift — the writer would keep
 * validating against theirs and the flush against ours. `flush.ts` imports it
 * directly; `people-wire.ts` is pure, so that costs the flush nothing.
 */
/**
 * Server-side bounds on the fields the device authors, mirrored from
 * `PersonNotesUpdateSchema`.
 *
 * Exported because the tag editor enforces the same ceilings while the user is
 * typing — a client limit looser than the server's is a field that accepts
 * input and then 400s five attempts later, from a screen that has long since
 * been dismissed.
 */
export const CRM_LIMITS = {
    notesMaxLength: 10_000,
    maxTags: 50,
    tagMaxLength: 64,
    displayNameMaxLength: 120,
} as const;


/**
 * What a `delete` op means for a merge-write endpoint.
 *
 * There is no DELETE for person enrichment, and there should not be: the
 * document holds the viewer's whole CRM record for that person, so removing it
 * would take the merge aliases and the label with it. "Delete my annotations"
 * is therefore a write that empties the two fields the device authors. The
 * label is deliberately left alone — clearing a person's name is a different
 * action from clearing your notes about them.
 */
export const CRM_CLEAR_PAYLOAD = { notes: '', tags: [] } as const;

/** `POST /api/v1/people/{targetUid}/notes` answers `{ success: true, data: null }`. */
export const CrmNotesResponseSchema = z.null();

/**
 * `GET /api/v1/people/{targetUid}/notes`.
 *
 * Read by exactly one thing: the `merge` flush below. The route returns empty
 * defaults rather than 404 when the viewer has never annotated this person, so
 * an absent record and a cleared one are the same shape here.
 */
export const CrmNotesReadSchema = z.object({
    notes: z.string(),
    tags: z.array(z.string()),
    displayName: z.string(),
});

/** Separator between two notes that met for the first time. */
const MERGE_SEPARATOR = '\n\n';

/**
 * Combine a note written on this device before the contact had an account with
 * whatever the server already held for the person they turned out to be.
 *
 * This runs **once per contact, ever** — at the moment a `tel:` number resolves
 * to a uid (`contacts.resolveTargetUid`). Before that the note is device-owned
 * and the server has never seen it; after it, the ordinary per-field LWW flush
 * takes over. So this is not a conflict policy, it is a one-time introduction,
 * and it is the only point at which two independently-authored notes about the
 * same person can collide.
 *
 * **Both are kept.** Last-write-wins is the house rule everywhere else in the
 * engine and it is wrong here: the two texts were written in ignorance of each
 * other, so neither is a revision of the other and picking one silently deletes
 * something the user typed. Concatenating is inelegant and visibly so, which is
 * the point — the user can see both and tidy up, which they cannot do with a
 * note that is simply gone.
 *
 * The dedupe cases matter more than they look. An empty side contributes
 * nothing, and an identical side is not appended, because the realistic way
 * this fires is a contact resolving on a second device that already pushed the
 * same note — which would otherwise double every note in the address book.
 */
/**
 * The tag half of the same one-time introduction.
 *
 * Tags are a **set**, so their merge is a union and needs none of the argument
 * {@link mergeNotes} does: two devices each adding "investor" produce one
 * "investor", and neither side's labels are lost. Comparison is
 * case-insensitive because "Investor" and "investor" are one label to a person
 * and would otherwise both survive the union and sit side by side in the chip
 * row.
 *
 * The server's spelling wins a case collision, on the same reasoning as the
 * notes order: its copy is the older of the two by construction.
 *
 * Truncated to the server's ceiling rather than allowed to 400 the whole merge —
 * a promotion that fails takes the notes with it, and losing the 51st tag is a
 * far better outcome than losing the note.
 */
export function mergeTags(
    serverTags: readonly string[],
    localTags: readonly string[],
): string[] {
    const merged: string[] = [];
    const seen = new Set<string>();
    for (const tag of [...serverTags, ...localTags]) {
        const trimmed = tag.trim();
        if (trimmed === '') continue;
        const key = trimmed.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push(trimmed);
    }
    return merged.slice(0, CRM_LIMITS.maxTags);
}

export function mergeNotes(serverNotes: string, localNotes: string): string {
    const server = serverNotes.trim();
    const local = localNotes.trim();
    if (server === '') return local;
    if (local === '') return server;
    // `includes` rather than equality: a note already merged once contains the
    // other, and re-resolving must not append it a second time.
    if (server.includes(local)) return server;
    if (local.includes(server)) return local;
    return `${server}${MERGE_SEPARATOR}${local}`;
}
