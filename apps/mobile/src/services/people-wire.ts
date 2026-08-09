import {
    comparePeopleBy,
    matchesPersonQuery,
    personLabel,
    personLabelOrEmpty,
    type MergedPerson,
    type PeopleSortKey,
} from '@vox-pop/shared/types/people';
import { EnrichedReplierSchema } from '@vox-pop/shared/types/views';
import { z } from 'zod';
import type { ContactRow, CrmEnrichmentRow } from '@/db';

/**
 * People wire shapes + the device/backend projection behind the Relationships
 * tab.
 *
 * **Imported, not mirrored.** Unlike `reply-wire.ts` — which re-declares the
 * BFF's *composition* shapes because they have no home in `@vox-pop/shared` —
 * `GET /api/v1/people` answers with `EnrichedReplier`, a shared schema the route
 * itself validates against. Re-deriving it here would be a second opinion about
 * a contract that already has exactly one. Same for the label precedence, the
 * sort comparator and the merge collapse, which live in
 * `@vox-pop/shared/types/people` so this screen and the web dashboard cannot
 * disagree about what a person is called or what "Most Active" means.
 *
 * **This module is pure** — no `op-sqlite`, no `react-native`, no `expo-*`, so
 * `vitest.config.ts` can reach it. The `ContactRow` / `CrmEnrichmentRow` imports
 * are `import type`, erased at compile time, so they don't drag the DB handle in.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHAT HAPPENED TO THE LOCAL `contacts` TABLE — the decision, and why
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * This tab used to read the device-local `contacts` table exclusively. It now
 * reads `GET /people`. That is **not** a replacement, and the local table is not
 * going anywhere: per spec § 3 the canonical split is deliberate — raw contact
 * fields are DEVICE-canonical (raw PII is never canonical server-side, § 7)
 * while CRM enrichment is backend-canonical. Neither source can render a person
 * on its own. So:
 *
 *   1. **One list, one row per person: `GET /people`.** A "relationship" in this
 *      product is someone you have actually exchanged voice with — the audience
 *      rollup is the only source that knows about replies, recency, notes, tags
 *      and merges, and those are what the screen is *for*.
 *
 *   2. **The device names them.** Every row is joined against the address book
 *      ({@link matchDeviceContact}) and, where a match exists, the *device's*
 *      name and avatar are what render — see {@link relationshipLabel}. This is
 *      the coexistence that matters: without it a caller you have known for
 *      twenty years shows up as "+15551234567" because the backend is not
 *      allowed to know their name. The join never writes the device name back to
 *      the server (that would make raw PII canonical server-side, § 7): it is
 *      display-time only, and the editable label beside it is the viewer's own
 *      CRM field.
 *
 *   3. **The address book keeps its own surface** at `app/contacts/` — the full
 *      list including people who have never called, lifecycle, the Attic, and
 *      FTS search over it. Those are address-book concepts, not relationship
 *      concepts: a number you have never heard from is allowlist material
 *      (§ 6/§ 7), and burying a 2,000-entry address book in a list of the eleven
 *      people who left you voicemail would make the tab useless for both jobs.
 *      `src/services/contacts.ts` is unchanged and still owns all of it.
 *
 * The join key is E.164 today, which is honest but partial — it resolves phone
 * callers (the dominant case: the § 2 voicemail pipeline mints a `users/` doc
 * per caller number) and cannot resolve an atproto replier at all. Closing that
 * gap is the discovery directory + `importContacts` work in spec § 7, which
 * populates `contacts.target_uid`; {@link matchDeviceContact} already prefers
 * that column, so it starts resolving the rest the day it is written.
 */

// ── Wire shapes ──────────────────────────────────────────────────────────────

/** `GET /api/v1/people` — the viewer's audience, un-merged. */
export const PeopleListSchema = z.array(EnrichedReplierSchema);

/**
 * `GET /api/v1/people/merge-map` — `primaryUid → aliases[]`.
 *
 * Values are scheme-prefixed identifiers (`uid:`, `tel:`, …), not bare uids;
 * `collapsePeopleByMergeMap` filters to the scheme it can resolve.
 */
export const MergeMapSchema = z.record(z.string(), z.array(z.string()));

/**
 * `GET /api/v1/people/{uid}/notes`, and the body `POST` accepts.
 *
 * The GET answers empty defaults rather than 404 for a person the viewer has
 * never annotated, so `.default()` here only covers a field the route drops.
 * The POST is a MERGE-write: an omitted key leaves the stored value alone, which
 * is what lets the notes autosave, the tag editor and the name field write
 * independently. `displayName: ''` clears the label.
 */
export const PersonNotesSchema = z.object({
    notes: z.string().default(''),
    tags: z.array(z.string()).default([]),
    displayName: z.string().default(''),
});
export type PersonNotes = z.infer<typeof PersonNotesSchema>;

/**
 * A queued enrichment write, as it round-trips through the outbox.
 *
 * Mirrors `PersonNotesUpdateSchema` in `@vox-pop/shared/api-codecs` including
 * its limits, so a payload the server would reject with a 400 is caught before
 * it is queued rather than retried five times. It is re-validated on the way
 * *out* of the outbox too: by then it has been through `JSON.stringify` and a
 * SQLite column, which is a boundary like any other.
 */
export const PersonNotesPatchSchema = z
    .object({
        notes: z.string().max(10_000).optional(),
        tags: z.array(z.string().max(64)).max(50).optional(),
        displayName: z.string().max(120).optional(),
    })
    // An empty patch would be a request that changes nothing; queueing one
    // means something upstream lost the edit.
    .refine((patch) => Object.keys(patch).length > 0, {
        message: 'A person-enrichment patch must carry at least one field',
    });
export type PersonNotesPatch = z.infer<typeof PersonNotesPatchSchema>;

// ── Device ⇄ backend projection ───────────────────────────────────────────────

/** One row of the Relationships list: a backend person, plus who the device thinks they are. */
export interface PersonRow {
    person: MergedPerson;
    /**
     * The address-book entry this person resolved to, or null. Carries the
     * device-canonical name and avatar, and the local id the address-book detail
     * screen is keyed by.
     */
    device: ContactRow | null;
}

/** Address book, indexed for the join. Built once per list render, not per row. */
export interface DeviceContactIndex {
    byTargetUid: Map<string, ContactRow>;
    byPhoneDigits: Map<string, ContactRow>;
}

/**
 * Reduce a phone number to its digits for comparison.
 *
 * Both sides *should* be E.164 already — Firebase Auth stores `+15551234567`
 * and the contacts import normalizes on device (§ 7) — but a hand-entered
 * contact can arrive as `+1 (555) 123-4567`, and losing someone's name to a pair
 * of parentheses is a silly way to fail.
 *
 * Punctuation only. A contact stored WITHOUT its country code deliberately does
 * not match: ten digits are ambiguous across countries, and where a miss costs a
 * name, a wrong match puts someone else's name on a voicemail. Rescuing those is
 * the import's job, where the device's own region is known.
 */
export function phoneDigits(phone: string | null | undefined): string {
    return (phone ?? '').replace(/\D/g, '');
}

export function indexDeviceContacts(contacts: readonly ContactRow[]): DeviceContactIndex {
    const byTargetUid = new Map<string, ContactRow>();
    const byPhoneDigits = new Map<string, ContactRow>();
    for (const contact of contacts) {
        if (contact.target_uid) byTargetUid.set(contact.target_uid, contact);
        const digits = phoneDigits(contact.phone_e164);
        // First writer wins: `contacts.phone_e164` has a unique index, so a
        // collision here means two rows that differ only in formatting, and
        // either answer names the same human.
        if (digits && !byPhoneDigits.has(digits)) byPhoneDigits.set(digits, contact);
    }
    return { byTargetUid, byPhoneDigits };
}

/**
 * Find the address-book entry for a person.
 *
 * `target_uid` first — it is an explicit resolution (written by the § 7 import,
 * not yet built) and outranks a number match. Then the person's own phone, then
 * any merged identity's, so merging a caller into an atproto account carries the
 * device name onto the merged row.
 */
export function matchDeviceContact(
    person: MergedPerson,
    index: DeviceContactIndex,
): ContactRow | null {
    const byUid = index.byTargetUid.get(person.profile.id);
    if (byUid) return byUid;
    for (const aliasUid of person.aliasUids) {
        const aliasMatch = index.byTargetUid.get(aliasUid);
        if (aliasMatch) return aliasMatch;
    }
    const digits = phoneDigits(person.phoneNumber);
    return (digits && index.byPhoneDigits.get(digits)) || null;
}

/** Join a collapsed people list against the address book. */
export function toPersonRows(
    people: readonly MergedPerson[],
    contacts: readonly ContactRow[],
): PersonRow[] {
    const index = indexDeviceContacts(contacts);
    return people.map((person) => ({ person, device: matchDeviceContact(person, index) }));
}

/**
 * What to call this person on this device.
 *
 * The shared precedence with one rung inserted: the **device's** name for them
 * sits above the target's own `displayName`/handle, because an address-book name
 * is what *this user* calls this person, and it is the field the device owns
 * outright. The viewer's CRM label still wins over it — that label is the one
 * this screen lets you edit, and a device name that outranked it would make the
 * name field look broken.
 */
export function relationshipLabel(row: PersonRow): string {
    return row.person.viewerDisplayName || deviceName(row) || personLabel(row.person);
}

/** {@link relationshipLabel}, but '' when nothing is set — for sorting and search. */
export function relationshipLabelOrEmpty(row: PersonRow): string {
    return row.person.viewerDisplayName || deviceName(row) || personLabelOrEmpty(row.person);
}

/** The address-book name, if the device has one worth showing. */
export function deviceName(row: PersonRow): string {
    return row.device?.name.trim() || '';
}

/** The number to show and to search against — the backend's, else the device's. */
export function personPhone(row: PersonRow): string | null {
    return row.person.phoneNumber || row.device?.phone_e164 || null;
}

/** Avatar source: the device's local image first — it is the one the user chose. */
export function personAvatarUri(row: PersonRow): string | null {
    return row.device?.avatar_uri || row.person.profile.avatarUrl || null;
}

/**
 * Every uid whose replies belong to this person — the primary plus any merged
 * identity. What the activity timeline queries `inbox_cache` by.
 */
export function personReplyAuthorUids(row: PersonRow): string[] {
    return [row.person.profile.id, ...row.person.aliasUids];
}

/** Sort by the label that is actually on screen. See the shared comparator. */
export function sortPersonRows(rows: readonly PersonRow[], sortBy: PeopleSortKey): PersonRow[] {
    return [...rows].sort((a, b) =>
        comparePeopleBy(sortBy, sortFieldsOf(a), sortFieldsOf(b)),
    );
}

/** Filter by name-as-displayed or phone number. Blank query matches everything. */
export function filterPersonRows(rows: readonly PersonRow[], query: string): PersonRow[] {
    return rows.filter((row) =>
        matchesPersonQuery(query, {
            label: relationshipLabelOrEmpty(row),
            phoneNumber: personPhone(row),
        }),
    );
}

function sortFieldsOf(row: PersonRow) {
    return {
        label: relationshipLabelOrEmpty(row),
        totalReplies: row.person.totalReplies,
        lastReplyDate: row.person.lastReplyDate,
    };
}

// ── CRM mirror projection ────────────────────────────────────────────────────

/**
 * A mirror row → the shape the UI edits.
 *
 * Tags are stored as a JSON array in one TEXT column. Parsing is tolerant: a
 * column written by a newer build (or hand-edited while debugging) must not throw
 * inside a render, and "no tags" is the safe degradation. Same posture as
 * `parseLocalDirty` in `inbox-cache.ts`.
 */
export function toPersonNotes(row: CrmEnrichmentRow | null): PersonNotes | null {
    if (row == null) return null;
    return {
        notes: row.notes ?? '',
        tags: parseTags(row.tags),
        displayName: row.display_name ?? '',
    };
}

export function parseTags(raw: string | null | undefined): string[] {
    if (!raw) return [];
    try {
        const parsed: unknown = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed.filter((tag): tag is string => typeof tag === 'string');
    } catch {
        return [];
    }
}

export function serializeTags(tags: readonly string[]): string {
    return JSON.stringify(tags);
}

/** Apply a merge-write patch to the notes the UI is holding. */
export function applyNotesPatch(current: PersonNotes, patch: PersonNotesPatch): PersonNotes {
    return {
        notes: patch.notes ?? current.notes,
        tags: patch.tags ?? current.tags,
        displayName: patch.displayName ?? current.displayName,
    };
}

/** Empty defaults — what the endpoint answers for a person never annotated. */
export function emptyPersonNotes(): PersonNotes {
    return { notes: '', tags: [], displayName: '' };
}
