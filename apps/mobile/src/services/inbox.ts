import { getDb, type InboxRow } from '@/db';
import { apiClient } from '@/lib/api-client';
import { ReplyFeedSchema, toInboxRows } from './reply-wire';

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
 * for instant/offline open, and `refreshFeed()` pulls from the BFF and writes
 * through to that cache.
 *
 * **Read path shape.** The cache is the render source, always — the network
 * only refreshes it. `refreshFeed()` therefore ends by returning
 * `listCached()` rather than the rows it just parsed, so an online render and
 * an offline render go through byte-identical code. That is what makes the
 * offline case a genuinely tested path instead of a fallback nobody exercises.
 */

/** How many replies one feed page pulls. The BFF caps this at 100. */
const FEED_PAGE_SIZE = 50;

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

/** One voicemail from the cache, or null if it isn't cached. */
export function getCached(id: string): InboxRow | null {
    const { rows } = getDb().executeSync(`SELECT * FROM inbox_cache WHERE id = ? LIMIT 1`, [id]);
    // Same double-step widening `listCached` uses — op-sqlite types rows as
    // `Record<string, Scalar>`, which doesn't structurally overlap the row
    // interface even though the DDL guarantees it does.
    return ((rows ?? []) as unknown as InboxRow[])[0] ?? null;
}

/**
 * Pull the newest page of the reply feed from the BFF and write it through to
 * the cache, then return the refreshed cache.
 *
 * Fronts `GET /api/v1/replies/feed` — the same endpoint the web dashboard's
 * cross-prompt Replies feed uses, so the two surfaces cannot disagree about what
 * is in the inbox.
 *
 * Only the first page is pulled. Pagination is deliberately deferred: the
 * endpoint is cursor-based and the cache already holds everything previously
 * seen, so a first page plus the accumulated cache is the correct
 * newest-first view until the list is long enough to need infinite scroll.
 */
export async function refreshFeed(): Promise<InboxRow[]> {
    const raw = await apiClient.getData<unknown>(`/replies/feed?limit=${FEED_PAGE_SIZE}`);
    // Validate at the boundary rather than trusting the wire — a shape change
    // upstream should surface here, not as an undefined deep inside a render.
    const feed = ReplyFeedSchema.parse(raw);
    upsertCached(toInboxRows(feed.items));
    return listCached();
}

/**
 * Mark a voicemail read locally, then tell the BFF.
 *
 * Local first so the dot clears instantly and the change survives a failed
 * request. The remote call is `POST /replies/{id}/read`, matching web.
 *
 * A failure is swallowed rather than thrown: read-state is the least
 * consequential thing the app syncs, and surfacing an error toast for it would
 * be noise. `upsertCached` deliberately does not overwrite `is_unread`, so a
 * later refresh cannot resurrect the dot — the local decision stands until the
 * outbox flush lands (`sync/engine.ts`) and makes this durable.
 */
export async function markReadSynced(id: string): Promise<void> {
    markRead(id);
    try {
        await apiClient.post(`/replies/${encodeURIComponent(id)}/read`);
    } catch {
        // Intentionally ignored — see above.
    }
}
