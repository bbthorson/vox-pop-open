import { getDb, type InboxRow } from '@/db';
import { apiClient } from '@/lib/api-client';
import {
    buildFeedPath,
    buildFeedWhere,
    buildSearchPath,
    orderRowsByIds,
    type InboxFilters,
} from './inbox-query';
import { ReplyFeedSchema, ReplySearchSchema, toInboxRows } from './reply-wire';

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
 * for instant/offline open, and the network only refreshes it.
 *
 * **Read path shape.** The cache is the render source, always. Every function
 * that returns rows ends by *querying SQLite* rather than returning what it
 * just parsed off the wire, so an online render and an offline render go
 * through byte-identical code. That is what makes the offline case a genuinely
 * tested path instead of a fallback nobody exercises.
 *
 * ── How filtered and paged results interact with `inbox_cache` ──────────────
 *
 * The cache's invariant is "every voicemail this device has ever seen". It is
 * **merge-only**: nothing is ever deleted, and a page is never treated as the
 * authoritative contents of anything. That is what makes filtering and paging
 * safe, and it is worth spelling out because the obvious implementations break
 * it:
 *
 *   1. **A page is a write-through, not a replacement.** `pullFeed` upserts
 *      whatever the server returned and then re-reads the cache. Pulling page 4
 *      of "Archived, prompt 9" adds four dozen rows and evicts nothing, so the
 *      unfiltered view still holds everything it did a moment ago. If a page
 *      ever cleared-then-inserted, one filtered scroll would amputate the
 *      inbox.
 *
 *   2. **Cursors are per-filter and never persisted.** A cursor from a filtered
 *      feed is a position in *that* filtered sequence; replaying it against a
 *      different filter would skip rows. Cursors therefore live only in the
 *      React Query entry keyed by those filters (`use-inbox.ts`), and changing
 *      the filter starts a new entry from a null cursor. Nothing about
 *      pagination is stored in SQLite.
 *
 *   3. **The rendered list is a cache query, not an accumulation of pages.**
 *      `listCachedFeed` returns *every* matching cached row, newest first — not
 *      a window of `pageCount × 50`. Paging deepens the cache; it does not
 *      define what is on screen. This is why there are no duplicate or skipped
 *      rows when a new voicemail arrives mid-scroll (the classic offset/cursor
 *      infinite-list bug): there is no per-page slicing to go stale. It also
 *      means the device shows history it paged in yesterday the instant the tab
 *      opens, before any request completes.
 *
 *   4. **Ordering is a property of the query, not of insertion order.** Rows
 *      arrive in whatever order the filters produced; `ORDER BY created_at
 *      DESC, id DESC` re-establishes newest-first on every read. (The `id`
 *      tiebreak keeps two same-millisecond voicemails from swapping places
 *      between renders.)
 *
 * The one honest cost: `nextCursor` is scoped to a React Query entry, so
 * pull-to-refresh restarts the server walk at page 2. No rows are lost — they
 * are already cached and still rendered — the app just re-walks a cursor it had
 * already passed if you keep scrolling after a refresh.
 */

/** Cached voicemails, newest first — the whole cache, unfiltered. */
export function listCached(): InboxRow[] {
    return listCachedFeed({ view: 'all', promptId: null });
}

/**
 * The rendered inbox: every cached row matching `filters`, newest first.
 *
 * Deliberately unbounded — see note 3 in the header. The cache holds the pages
 * this device has pulled, which is the same order of magnitude as what a
 * `FlatList` is already windowing over.
 */
export function listCachedFeed(filters: InboxFilters): InboxRow[] {
    const { clause, params } = buildFeedWhere(filters);
    const { rows } = getDb().executeSync(
        `SELECT * FROM inbox_cache ${clause} ORDER BY created_at DESC, id DESC`,
        params,
    );
    return (rows ?? []) as unknown as InboxRow[];
}

export function markRead(id: string): void {
    getDb().executeSync(
        `UPDATE inbox_cache SET is_unread = 0, updated_at = ? WHERE id = ?`,
        [Date.now(), id],
    );
}

/**
 * Upsert a batch of voicemail rows from a backend pull (per-field LWW upstream).
 *
 * `status` IS refreshed on conflict and `is_unread` is NOT — the asymmetry is
 * the point. Archiving only happens on web, so the wire is the only source of
 * `status` and a stale local copy has nothing to defend. Read-state is the
 * opposite: the device clears the dot the moment a voicemail is opened, before
 * `POST /replies/{id}/read` has landed (and possibly while offline), so letting
 * a refresh write `is_unread` back would resurrect dots the owner already
 * cleared.
 */
export function upsertCached(rows: InboxRow[]): void {
    if (rows.length === 0) return;
    const db = getDb();
    db.executeSync('BEGIN TRANSACTION');
    try {
        for (const r of rows) {
            db.executeSync(
                `INSERT INTO inbox_cache (
                    id, prompt_id, caller_uid, caller_label, audio_url, duration_ms,
                    transcript, summary, is_unread, status, created_at, updated_at
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT(id) DO UPDATE SET
                    prompt_id = excluded.prompt_id,
                    caller_uid = excluded.caller_uid,
                    caller_label = excluded.caller_label,
                    audio_url = excluded.audio_url,
                    duration_ms = excluded.duration_ms,
                    transcript = excluded.transcript,
                    summary = excluded.summary,
                    status = excluded.status,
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
                    r.status,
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
    // Same double-step widening `listCachedFeed` uses — op-sqlite types rows as
    // `Record<string, Scalar>`, which doesn't structurally overlap the row
    // interface even though the DDL guarantees it does.
    return ((rows ?? []) as unknown as InboxRow[])[0] ?? null;
}

/** Cached rows for a set of ids, in whatever order SQLite returns them. */
function listCachedByIds(ids: readonly string[]): InboxRow[] {
    if (ids.length === 0) return [];
    // One placeholder per id — the ids themselves are always bound, never
    // interpolated. A search page is capped at the BFF's 100-reply scan, well
    // inside SQLite's default 999-variable limit.
    const placeholders = ids.map(() => '?').join(', ');
    const { rows } = getDb().executeSync(
        `SELECT * FROM inbox_cache WHERE id IN (${placeholders})`,
        [...ids],
    );
    return (rows ?? []) as unknown as InboxRow[];
}

/** One page of the feed: the refreshed cache, plus where to continue from. */
export interface FeedSnapshot {
    rows: InboxRow[];
    /** Server cursor for the next page of *history*; null = inbox exhausted. */
    nextCursor: string | null;
}

/**
 * Pull one page of the reply feed from the BFF, write it through to the cache,
 * and return the refreshed cache.
 *
 * Fronts `GET /api/v1/replies/feed` — the same endpoint the web dashboard's
 * cross-prompt Replies feed uses, so the two surfaces cannot disagree about what
 * is in the inbox, nor about what a filter means.
 *
 * `cursor` null pulls the newest page (a refresh); a cursor pulls the next page
 * of history (infinite scroll). Both write through identically — see notes 1–3
 * in the header for why the returned rows are the *whole* matching cache rather
 * than the page that was just fetched.
 */
export async function pullFeed(
    filters: InboxFilters,
    cursor: string | null,
): Promise<FeedSnapshot> {
    const raw = await apiClient.getData<unknown>(buildFeedPath(filters, cursor));
    // Validate at the boundary rather than trusting the wire — a shape change
    // upstream should surface here, not as an undefined deep inside a render.
    const feed = ReplyFeedSchema.parse(raw);
    upsertCached(toInboxRows(feed.items));
    return { rows: listCachedFeed(filters), nextCursor: feed.nextCursor };
}

/**
 * Cross-prompt transcript search, scoped by the same filters as the feed.
 *
 * The server owns *which* replies match — it scans a window the device may not
 * have cached, and matching locally instead would quietly return a subset while
 * looking authoritative. But the rows are re-read from the cache afterwards, so
 * a hit and the same voicemail in the feed are the same object: a dot cleared
 * offline stays cleared when the voicemail turns up in a search.
 */
export async function searchReplies(
    query: string,
    filters: InboxFilters,
): Promise<InboxRow[]> {
    const raw = await apiClient.getData<unknown>(buildSearchPath(query, filters));
    const result = ReplySearchSchema.parse(raw);
    const fetched = toInboxRows(result.items);
    upsertCached(fetched);
    const ids = fetched.map((row) => row.id);
    return orderRowsByIds(listCachedByIds(ids), ids);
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
