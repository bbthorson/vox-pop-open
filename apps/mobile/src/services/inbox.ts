import { getDb, type InboxRow } from '@/db';

/**
 * Inbox service — voicemail (spec § 2, § 10).
 *
 * The inbox is the async destination of the shipped server-side call pipeline:
 * a missed/screened call is greeted by the owner's own live prompt and the
 * recording lands as an Antiphony REPLY POST on that prompt, enriched async by
 * `functions` (transcript/summary). Canonical home is Antiphony (reply posts) +
 * BFF app-enrichment; the device keeps a read cache (`inbox_cache`).
 *
 * Reframed for mobile: a "reply" IS a voicemail. Reads are served from the cache
 * for instant/offline open; the sync engine refreshes it from the BFF inbox
 * reads (pull — see sync/engine.ts).
 */

/** Cached voicemails, newest first. */
export function listCached(): InboxRow[] {
    const { rows } = getDb().executeSync(
        `SELECT * FROM inbox_cache ORDER BY created_at DESC`,
    );
    return (rows ?? []) as unknown as InboxRow[];
}

export function unreadCount(): number {
    const { rows } = getDb().executeSync(
        `SELECT COUNT(*) AS n FROM inbox_cache WHERE is_unread = 1`,
    );
    return Number(rows?.[0]?.n ?? 0);
}

export function markRead(id: string): void {
    getDb().executeSync(
        `UPDATE inbox_cache SET is_unread = 0, updated_at = ? WHERE id = ?`,
        [Date.now(), id],
    );
}

/** Upsert a batch of voicemail rows from a backend pull (per-field LWW upstream). */
export function upsertCached(rows: InboxRow[]): void {
    if (rows.length === 0) return;
    const db = getDb();
    db.executeSync('BEGIN TRANSACTION');
    try {
        for (const r of rows) {
            db.executeSync(
                `INSERT INTO inbox_cache (
                    id, prompt_id, caller_uid, caller_label, audio_url, duration_ms,
                    transcript, summary, is_unread, created_at, updated_at
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT(id) DO UPDATE SET
                    prompt_id = excluded.prompt_id,
                    caller_uid = excluded.caller_uid,
                    caller_label = excluded.caller_label,
                    audio_url = excluded.audio_url,
                    duration_ms = excluded.duration_ms,
                    transcript = excluded.transcript,
                    summary = excluded.summary,
                    created_at = excluded.created_at,
                    updated_at = excluded.updated_at`,
                [
                    r.id,
                    r.prompt_id,
                    r.caller_uid,
                    r.caller_label,
                    r.audio_url,
                    r.duration_ms,
                    r.transcript,
                    r.summary,
                    r.is_unread,
                    r.created_at,
                    r.updated_at,
                ],
            );
        }
        db.executeSync('COMMIT');
    } catch (err) {
        db.executeSync('ROLLBACK');
        throw err;
    }
}
