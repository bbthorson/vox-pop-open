import { getDb, type ContactRow, type LifecycleStatus } from '@/db';
import { parseTags, serializeTagsOrNull } from '@/lib/tags';
import { enqueue } from '@/sync/outbox';

/**
 * Contacts service — the "contacts app" core (spec § 5).
 *
 * Contacts are DEVICE-CANONICAL: this is the source of truth for raw contact
 * fields (name/number/avatar). Raw PII never becomes canonical server-side
 * (privacy posture § 7) — only hashed numbers leave the device, and only via
 * the discovery-directory importContacts RPC (Phase 2), never through this
 * service.
 *
 * Lifecycle + the Attic (§ 5):
 *   - `active` / `dormant` show in the main list.
 *   - `archived` = "the Attic": hidden from the main list to cut clutter, never
 *     destructively deleted, and ALWAYS FTS-searchable.
 * (Blocking is a screening rule, NOT a lifecycle state — see services/screening.)
 *
 * FTS: every write mirrors name/notes/tags into `contacts_fts` so the Attic
 * stays searchable. Callers that change a note or a tag must re-index via
 * `reindexFts`, or the Attic gets a note it cannot find.
 *
 * Notes AND tags have two homes, decided by whether the contact has a Vox Pop
 * account: `contacts.notes` / `contacts.tags` (canonical, device-only, written
 * by `setLocalNotes` / `setLocalTags` below) when they do not, and the CRM
 * enrichment mirror when they do. `resolveTargetUid` is the single transition
 * between them and it moves both. `hooks/use-contact-annotations.ts` holds the
 * dispatch and the reasoning; migrations v4 and v5 hold the split itself.
 */

const MAIN_LIST_STATUSES: LifecycleStatus[] = ['active', 'dormant'];

/** Contacts for the main list (Attic excluded), most-recently-interacted first. */
export function listMain(): ContactRow[] {
    const db = getDb();
    const placeholders = MAIN_LIST_STATUSES.map(() => '?').join(',');
    const { rows } = db.executeSync(
        `SELECT * FROM contacts
         WHERE lifecycle_status IN (${placeholders})
         ORDER BY last_interaction_ts DESC NULLS LAST, name ASC`,
        MAIN_LIST_STATUSES,
    );
    return (rows ?? []) as unknown as ContactRow[];
}

/** The Attic: archived contacts only. */
export function listAttic(): ContactRow[] {
    const { rows } = getDb().executeSync(
        `SELECT * FROM contacts WHERE lifecycle_status = 'archived' ORDER BY name ASC`,
    );
    return (rows ?? []) as unknown as ContactRow[];
}

export function getById(id: string): ContactRow | null {
    const { rows } = getDb().executeSync(`SELECT * FROM contacts WHERE id = ? LIMIT 1`, [id]);
    return (rows?.[0] as unknown as ContactRow) ?? null;
}

/**
 * Full-text search across name + notes + tags — includes the Attic (that's the
 * point: archived contacts stay findable). Returns contacts ordered by FTS rank.
 */
export function search(query: string): ContactRow[] {
    const trimmed = query.trim();
    if (!trimmed) return listMain();
    const db = getDb();
    // Raw input can't go straight into a FTS5 MATCH: characters like " ( ) * : ^ -
    // are query-syntax and an unbalanced one throws a parser error that would
    // crash the whole search. Strip them, then prefix-match the trailing token so
    // search-as-you-type still works. Belt-and-suspenders: if FTS still rejects
    // the input for any reason, fall back to a LIKE scan on name.
    const cleaned = trimmed.replace(/["()*:^-]/g, ' ').replace(/\s+/g, ' ').trim();
    if (cleaned) {
        try {
            const { rows } = db.executeSync(
                `SELECT c.* FROM contacts_fts f
                 JOIN contacts c ON c.id = f.contact_id
                 WHERE contacts_fts MATCH ?
                 ORDER BY rank`,
                [`${cleaned}*`],
            );
            return (rows ?? []) as unknown as ContactRow[];
        } catch {
            // fall through to the LIKE fallback below
        }
    }
    const { rows } = db.executeSync(
        `SELECT * FROM contacts WHERE name LIKE ? ORDER BY name ASC`,
        [`%${trimmed}%`],
    );
    return (rows ?? []) as unknown as ContactRow[];
}

/**
 * Save a note on a contact who is NOT on Vox Pop.
 *
 * Canonical here, not a mirror: with no `target_uid` there is no server-side
 * person to attach it to, so the note is device-owned like the name beside it
 * (v4 migration). Nothing is enqueued — there is nowhere to send it. A contact
 * WITH an account goes through `crm-enrichment.ts` instead, and
 * `hooks/use-contact-annotations.ts` is what picks between the two.
 *
 * The FTS re-index rides along in the same transaction so the Attic never has a
 * note it cannot find (§ 5).
 */
export function setLocalNotes(contactId: string, notes: string): void {
    writeLocalAnnotation(contactId, { notes });
}

/**
 * Replace the tags on a contact who is NOT on Vox Pop. Canonical here, for the
 * same reason as {@link setLocalNotes} — see the v5 migration.
 */
export function setLocalTags(contactId: string, tags: readonly string[]): void {
    writeLocalAnnotation(contactId, { tags: serializeTagsOrNull(tags) });
}

/**
 * Write one device-canonical annotation and re-index in the same transaction.
 *
 * Both columns are re-supplied to `reindexFtsRows` on every write, whichever one
 * changed: the FTS row is deleted and re-inserted wholesale, so passing only the
 * field that moved would drop the other out of the index — a note you can read
 * and cannot search for, which is the exact failure the Attic (§ 5) cannot
 * afford.
 */
function writeLocalAnnotation(
    contactId: string,
    change: { notes?: string; tags?: string | null },
): void {
    const db = getDb();
    const contact = getById(contactId);
    if (!contact) return;

    const notes = change.notes ?? contact.notes ?? '';
    const tags = change.tags === undefined ? contact.tags : change.tags;

    db.executeSync('BEGIN TRANSACTION');
    try {
        db.executeSync(
            `UPDATE contacts SET notes = ?, tags = ?, updated_at = ? WHERE id = ?`,
            [notes, tags, Date.now(), contactId],
        );
        reindexFtsRows(db, contactId, contact.name, notes, tags);
        db.executeSync('COMMIT');
    } catch (err) {
        db.executeSync('ROLLBACK');
        throw err;
    }
}

/**
 * Attach a resolved Vox Pop account to a contact — the one transition between
 * the two homes a note or a tag can have.
 *
 * This is what the discovery directory's `importContacts` will call when a
 * hashed number matches a uid (§ 7). It is written now, ahead of that, because
 * the alternative is a `contacts.notes` column with no defined exit: the moment
 * a contact gains an account, a device-owned note and a server-owned one exist
 * for the same person and something has to say what becomes of them.
 *
 * What becomes of them: the local annotations MOVE. Both fields are written into
 * the CRM mirror so the detail screen keeps rendering them, queued as a `merge`
 * (which reads the server's copy and keeps both sides — `mergeNotes` appends,
 * `mergeTags` unions), and cleared from `contacts` so exactly one home is ever
 * populated.
 *
 * One transaction. A uid set without the annotations moving would strand them in
 * columns nothing reads any more.
 */
export function resolveTargetUid(contactId: string, targetUid: string): void {
    const db = getDb();
    const contact = getById(contactId);
    if (!contact || contact.target_uid === targetUid) return;

    const notes = (contact.notes ?? '').trim();
    const tags = parseTags(contact.tags);
    const hasAnnotations = notes !== '' || tags.length > 0;

    db.executeSync('BEGIN TRANSACTION');
    try {
        db.executeSync(
            `UPDATE contacts SET target_uid = ?, notes = NULL, tags = NULL, updated_at = ?
             WHERE id = ?`,
            [targetUid, Date.now(), contactId],
        );
        if (hasAnnotations) {
            db.executeSync(
                `INSERT INTO crm_enrichment_mirror (target_uid, notes, tags, updated_at)
                 VALUES (?, ?, ?, ?)
                 ON CONFLICT(target_uid) DO UPDATE SET
                    notes = excluded.notes,
                    tags = excluded.tags,
                    updated_at = excluded.updated_at`,
                [targetUid, notes, serializeTagsOrNull(tags), Date.now()],
            );
        }
        db.executeSync('COMMIT');
    } catch (err) {
        db.executeSync('ROLLBACK');
        throw err;
    }

    // Outside the transaction: `enqueue` notifies the sync scheduler, and a
    // listener that reads the DB must not run inside a write we might roll back.
    if (hasAnnotations) {
        enqueue('crm_enrichment', 'merge', targetUid, { notes, tags });
    }
}

/** Move a contact to a lifecycle state. Archiving = "send to the Attic". */
export function setLifecycle(id: string, status: LifecycleStatus): void {
    getDb().executeSync(
        `UPDATE contacts SET lifecycle_status = ?, updated_at = ? WHERE id = ?`,
        [status, Date.now(), id],
    );
}

/**
 * Upsert a contact row and keep its FTS entry in sync.
 *
 * `notes` is optional and **never cleared by an import**: `COALESCE` leaves an
 * existing note alone when the incoming row carries none. A re-import of the
 * address book brings names and numbers, not annotations, and wiping what the
 * user typed because the OS contact card has no field for it would be the worst
 * kind of silent loss.
 */
export function upsert(
    contact: Omit<ContactRow, 'updated_at' | 'notes' | 'tags'> & {
        notes?: string | null;
        tags?: string | null;
    },
): void {
    const db = getDb();
    const now = Date.now();
    db.executeSync('BEGIN TRANSACTION');
    try {
        db.executeSync(
            `INSERT INTO contacts (
                id, name, phone_e164, phone_hash, avatar_uri, lifecycle_status,
                last_interaction_ts, cadence_days, relationship_score, target_uid,
                notes, tags, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                phone_e164 = excluded.phone_e164,
                phone_hash = excluded.phone_hash,
                avatar_uri = excluded.avatar_uri,
                lifecycle_status = excluded.lifecycle_status,
                last_interaction_ts = excluded.last_interaction_ts,
                cadence_days = excluded.cadence_days,
                relationship_score = excluded.relationship_score,
                target_uid = excluded.target_uid,
                notes = COALESCE(excluded.notes, notes),
                tags = COALESCE(excluded.tags, tags),
                updated_at = excluded.updated_at`,
            [
                contact.id,
                contact.name,
                contact.phone_e164,
                contact.phone_hash,
                contact.avatar_uri,
                contact.lifecycle_status,
                contact.last_interaction_ts,
                contact.cadence_days,
                contact.relationship_score,
                contact.target_uid,
                contact.notes ?? null,
                contact.tags ?? null,
                now,
            ],
        );
        reindexFtsRows(db, contact.id, contact.name, contact.notes ?? null, contact.tags ?? null);
        db.executeSync('COMMIT');
    } catch (err) {
        db.executeSync('ROLLBACK');
        throw err;
    }
}

/** Re-index a contact's FTS row after its name/notes/tags change. */
export function reindexFts(
    contactId: string,
    name: string,
    notes: string | null,
    tags: string | null,
): void {
    const db = getDb();
    db.executeSync('BEGIN TRANSACTION');
    try {
        reindexFtsRows(db, contactId, name, notes, tags);
        db.executeSync('COMMIT');
    } catch (err) {
        db.executeSync('ROLLBACK');
        throw err;
    }
}

// Delete-then-insert keeps the external-content FTS row canonical without
// relying on triggers (op-sqlite FTS5 external-content triggers are fiddly in a
// monorepo build; explicit maintenance is simpler and the write volume is low).
// Runs on the shared handle via synchronous executeSync — callers wrap it in a
// BEGIN/COMMIT so its two statements land atomically with the caller's write.
function reindexFtsRows(
    db: ReturnType<typeof getDb>,
    contactId: string,
    name: string,
    notes: string | null,
    tags: string | null,
): void {
    db.executeSync(`DELETE FROM contacts_fts WHERE contact_id = ?`, [contactId]);
    db.executeSync(
        `INSERT INTO contacts_fts (contact_id, name, notes, tags) VALUES (?, ?, ?, ?)`,
        [contactId, name, notes ?? '', tags ?? ''],
    );
}
