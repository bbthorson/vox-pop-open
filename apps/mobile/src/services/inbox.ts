import { getDb, type InboxRow, type ReplyInboxStatus } from '@/db';
import { apiClient } from '@/lib/api-client';
import { markLocalDirty, reconcileCachedRow, type LocalField } from './inbox-cache';
import {
    buildFeedPath,
    buildFeedWhere,
    buildSearchPath,
    orderRowsByIds,
    type InboxFilters,
} from './inbox-query';
import {
    ReplyDownloadSchema,
    ReplyFeedSchema,
    ReplySearchSchema,
    ReplyWireSchema,
    postIdFromUri,
    toInboxRows,
    type ReplyDownload,
    type ReplyWire,
} from './reply-wire';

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
 *
 * ── Write path shape ───────────────────────────────────────────────────────
 *
 * Every mutation is two separable halves: a synchronous local write against
 * `inbox_cache` (`markRead`, `markUnread`, `setStatus`, `setNotes`) and a
 * network push (`pushRead`, `pushUnread`, `pushStatus`, `pushNotes`). They are
 * separate because React Query wants the local write in `onMutate` and the
 * request in `mutationFn`; bundling them means the row does not change until the
 * response comes back, which is exactly the latency an optimistic write exists
 * to remove. `hooks/use-inbox.ts` composes them and owns rollback, and
 * `inbox-cache.ts` owns the merge rules the local writes rely on.
 */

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

/**
 * The UPDATE for each locally-owned column, written out in full.
 *
 * Interpolating the column name into one shared statement would be shorter and
 * would also be the one place in this file where SQL is assembled from a
 * variable. The union is closed and the map is exhaustive, so the compiler
 * catches a missing case; nothing here is worth building a string for.
 */
const LOCAL_WRITE_SQL: Record<LocalField, string> = {
    is_unread: `UPDATE inbox_cache SET is_unread = ?, local_dirty = ?, updated_at = ? WHERE id = ?`,
    status: `UPDATE inbox_cache SET status = ?, local_dirty = ?, updated_at = ? WHERE id = ?`,
    notes: `UPDATE inbox_cache SET notes = ?, local_dirty = ?, updated_at = ? WHERE id = ?`,
};

/**
 * Write one locally-owned field and flag it unconfirmed.
 *
 * A no-op for a row that isn't cached: every one of these actions is reached
 * from a rendered voicemail, so an absent row means the cache was cleared under
 * us, and inserting a stub keyed by id would put a voicemail with no caller and
 * no audio into the feed.
 */
function writeLocalField(id: string, field: LocalField, value: string | number): void {
    const existing = getCached(id);
    if (!existing) return;
    getDb().executeSync(LOCAL_WRITE_SQL[field], [
        value,
        markLocalDirty(existing.local_dirty, field),
        Date.now(),
        id,
    ]);
}

/**
 * Put a locally-owned field back exactly as it was, flag included.
 *
 * The rollback half of an optimistic write. Restoring `local_dirty` verbatim
 * matters: clearing it instead would hand the field back to the server while a
 * *different* field on the same row is still mid-flight.
 */
export function restoreLocalField(id: string, field: LocalField, snapshot: InboxRow): void {
    const value =
        field === 'is_unread'
            ? snapshot.is_unread
            : field === 'status'
              ? snapshot.status
              : snapshot.notes;
    getDb().executeSync(LOCAL_WRITE_SQL[field], [value, snapshot.local_dirty, Date.now(), id]);
}

/** Mark a voicemail read locally. */
export function markRead(id: string): void {
    writeLocalField(id, 'is_unread', 0);
}

/** Mark a voicemail unread again locally — the undo for {@link markRead}. */
export function markUnread(id: string): void {
    writeLocalField(id, 'is_unread', 1);
}

/** Archive or restore a voicemail locally. */
export function setStatus(id: string, status: ReplyInboxStatus): void {
    writeLocalField(id, 'status', status);
}

/** Save the owner's private notes locally. */
export function setNotes(id: string, notes: string): void {
    writeLocalField(id, 'notes', notes);
}

/**
 * Upsert a batch of voicemail rows from a backend pull.
 *
 * This used to hard-code which columns a pull may overwrite: `status` yes (the
 * wire was its only source), `is_unread` never (the device clears the dot before
 * the request lands). Giving the device an archive affordance retires that
 * split — `status` is now written from both ends — so the decision moves to
 * `reconcileCachedRow`, which protects a locally-owned column only while it
 * holds an unconfirmed local write and hands it back to the server as soon as
 * the two agree. See `inbox-cache.ts` for why that converges.
 *
 * By the time the upsert runs, that decision is baked into the row, so every
 * column can be written unconditionally.
 */
export function upsertCached(rows: InboxRow[]): void {
    if (rows.length === 0) return;
    const db = getDb();

    // One SELECT for the whole page rather than a read per row — the same
    // no-N+1 rule the server-side hydration follows. A feed page is 50 rows and
    // a search scan 100, both well inside SQLite's 999-variable limit.
    const cached = new Map(
        listCachedByIds(rows.map((r) => r.id)).map((row) => [row.id, row] as const),
    );
    const merged = rows.map((row) => reconcileCachedRow(cached.get(row.id) ?? null, row));

    db.executeSync('BEGIN TRANSACTION');
    try {
        for (const r of merged) {
            db.executeSync(
                `INSERT INTO inbox_cache (
                    id, prompt_id, caller_uid, caller_label, audio_url, duration_ms,
                    transcript, summary, sentiment, energy_level, engagement_score,
                    is_unread, status, notes, local_dirty, created_at, updated_at
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT(id) DO UPDATE SET
                    prompt_id = excluded.prompt_id,
                    caller_uid = excluded.caller_uid,
                    caller_label = excluded.caller_label,
                    audio_url = excluded.audio_url,
                    duration_ms = excluded.duration_ms,
                    transcript = excluded.transcript,
                    summary = excluded.summary,
                    sentiment = excluded.sentiment,
                    energy_level = excluded.energy_level,
                    engagement_score = excluded.engagement_score,
                    is_unread = excluded.is_unread,
                    status = excluded.status,
                    notes = excluded.notes,
                    local_dirty = excluded.local_dirty,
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
                    r.sentiment,
                    r.energy_level,
                    r.engagement_score,
                    r.is_unread,
                    r.status,
                    r.notes,
                    r.local_dirty,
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

/**
 * Every cached voicemail from any of `callerUids`, newest first.
 *
 * The Relationships tab's activity timeline. It reads the cache rather than
 * fetching, and that is a strict improvement on how web builds the same panel:
 * `PersonDetailPanel` pulls a 100-reply page of the whole inbox and filters it
 * down to one author, because the BFF's feed takes no `authorUid` (it answers
 * exactly one question — "replies to MY prompts"). Here that filter is a `WHERE`
 * over rows the device already has, so the panel is instant, works offline, and
 * costs no request. `(tabs)/_layout` mounts the feed query for the unread badge,
 * so the cache is warm whichever tab you opened first.
 *
 * The honest limit: it can only show what has been pulled. The authoritative
 * all-time count is the rollup's `totalReplies`, which is why the panel shows
 * both and labels this one "recent".
 *
 * Takes a SET of uids because a merged person is several authors — omitting the
 * aliases would make a merge look like it lost the other identity's voicemails.
 */
export function listCachedByCallers(callerUids: readonly string[], limit = 50): InboxRow[] {
    if (callerUids.length === 0) return [];
    const placeholders = callerUids.map(() => '?').join(', ');
    const { rows } = getDb().executeSync(
        `SELECT * FROM inbox_cache
         WHERE caller_uid IN (${placeholders})
         ORDER BY created_at DESC, id DESC
         LIMIT ?`,
        [...callerUids, limit],
    );
    return (rows ?? []) as unknown as InboxRow[];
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
/**
 * Ephemeral in-memory cache of short-lived signed playback URLs (`exp` + `sig`).
 * Never persisted to SQLite (`cacheableAudioUrl()` strips them to `null` before
 * writing `inbox_cache`). Cleared on account switch/sign-out.
 */
const signedAudioUrlCache = new Map<string, { url: string; expiresAtMs: number }>();
const SIGNED_URL_EXPIRY_BUFFER_MS = 60_000;
const DEFAULT_SIGNED_URL_TTL_MS = 45 * 60_000;

function parseSignedUrlExpiryMs(url: string): number {
    try {
        const exp = new URL(url).searchParams.get('exp');
        if (exp) {
            const parsed = Number(exp);
            if (Number.isFinite(parsed) && parsed > 0) {
                // Antiphony `exp` is Unix seconds.
                return parsed < 1e12 ? parsed * 1000 : parsed;
            }
        }
    } catch {
        // Fall through to conservative default TTL.
    }
    return Date.now() + DEFAULT_SIGNED_URL_TTL_MS;
}

function rememberSignedAudioUrls(items: readonly ReplyWire[]): void {
    for (const item of items) {
        const url = item.embed?.url;
        if (!url) continue;
        const id = postIdFromUri(item.uri);
        signedAudioUrlCache.set(id, { url, expiresAtMs: parseSignedUrlExpiryMs(url) });
    }
}

export function clearSignedAudioUrlCache(): void {
    signedAudioUrlCache.clear();
}

/**
 * Return a usable playback URL for a reply without persisting signed credentials
 * to SQLite. Uses the in-memory cache when fresh, otherwise fetches a fresh
 * signed URL from `GET /replies/{id}`.
 */
export async function fetchReplyAudioUrl(id: string): Promise<string | null> {
    const cached = signedAudioUrlCache.get(id);
    if (cached && cached.expiresAtMs - Date.now() > SIGNED_URL_EXPIRY_BUFFER_MS) {
        return cached.url;
    }

    const raw = await apiClient.getData<unknown>(`/replies/${encodeURIComponent(id)}`);
    const wire = ReplyWireSchema.parse(raw);
    const url = wire.embed?.url ?? null;
    if (url) {
        signedAudioUrlCache.set(id, { url, expiresAtMs: parseSignedUrlExpiryMs(url) });
    }
    return url;
}

export async function pullFeed(
    filters: InboxFilters,
    cursor: string | null,
): Promise<FeedSnapshot> {
    const raw = await apiClient.getData<unknown>(buildFeedPath(filters, cursor));
    // Validate at the boundary rather than trusting the wire — a shape change
    // upstream should surface here, not as an undefined deep inside a render.
    const feed = ReplyFeedSchema.parse(raw);
    rememberSignedAudioUrls(feed.items);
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
    rememberSignedAudioUrls(result.items);
    const fetched = toInboxRows(result.items);
    upsertCached(fetched);
    const ids = fetched.map((row) => row.id);
    return orderRowsByIds(listCachedByIds(ids), ids);
}

/**
 * Tell the BFF a voicemail was read. The local write is the caller's job.
 *
 * A failure is swallowed rather than thrown: read-state is the least
 * consequential thing the app syncs, the user never asked for it (opening the
 * voicemail did), and surfacing an error toast for it would be noise. The local
 * decision stands — the row stays flagged, so a later refresh cannot resurrect
 * the dot, and the pull after the write finally lands is what clears the flag.
 */
export async function pushRead(id: string): Promise<void> {
    try {
        await apiClient.post(`/replies/${encodeURIComponent(id)}/read`);
    } catch {
        // Intentionally ignored — see above.
    }
}

/**
 * Tell the BFF a voicemail is unread again.
 *
 * Unlike {@link pushRead} this throws: marking unread is an explicit action the
 * user will check the result of, so the caller rolls the row back and says so.
 */
export async function pushUnread(id: string): Promise<void> {
    await apiClient.delete(`/replies/${encodeURIComponent(id)}/read`);
}

/** Archive or restore a voicemail on the BFF. Throws — the caller rolls back. */
export async function pushStatus(id: string, status: ReplyInboxStatus): Promise<void> {
    await apiClient.patch(`/replies/${encodeURIComponent(id)}/status`, { status });
}

/** Save private notes on the BFF. Throws — the notes field offers a retry. */
export async function pushNotes(id: string, notes: string): Promise<void> {
    await apiClient.patch(`/replies/${encodeURIComponent(id)}/notes`, { notes });
}

/**
 * Resolve a named, editor-importable copy of a voicemail.
 *
 * `GET /replies/{id}/download` authorizes the request and hands back a URL for
 * an mp3 rendition (the stored blob is webm/opus named after its content
 * address), or, with `format: 'original'` when no rendition is available, a URL
 * for the stored upload under its real extension. Both are BFF media URLs that
 * send `Content-Disposition`.
 * The first call for a given recording may transcode, so callers keep a pending
 * state. The resolved URL needs no bearer of its own, which is what lets the OS
 * fetch it — see `hooks/use-reply-download.ts`.
 */
export async function resolveDownload(id: string): Promise<ReplyDownload> {
    const raw = await apiClient.getData<unknown>(`/replies/${encodeURIComponent(id)}/download`);
    return ReplyDownloadSchema.parse(raw);
}
