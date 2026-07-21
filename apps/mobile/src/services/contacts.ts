import { getDb, type ContactRow, type LifecycleStatus } from '@/db';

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
 * stays searchable. Notes/tags live on the CRM enrichment mirror; callers that
 * change them should re-index via `reindexFts`.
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

/** Move a contact to a lifecycle state. Archiving = "send to the Attic". */
export function setLifecycle(id: string, status: LifecycleStatus): void {
    getDb().executeSync(
        `UPDATE contacts SET lifecycle_status = ?, updated_at = ? WHERE id = ?`,
        [status, Date.now(), id],
    );
}

/** Upsert a contact row and keep its FTS entry in sync. */
export function upsert(
    contact: Omit<ContactRow, 'updated_at'> & { notes?: string | null; tags?: string | null },
): void {
    const db = getDb();
    const now = Date.now();
    db.executeSync('BEGIN TRANSACTION');
    try {
        db.executeSync(
            `INSERT INTO contacts (
                id, name, phone_e164, phone_hash, avatar_uri, lifecycle_status,
                last_interaction_ts, cadence_days, relationship_score, target_uid, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
