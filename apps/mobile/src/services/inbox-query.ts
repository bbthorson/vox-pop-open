import { replyViewToFilters, type ReplyFeedView } from '@vox-pop/shared/types/replies';

/**
 * The inbox's filter model, expressed twice: as BFF query params, and as a
 * SQLite `WHERE` clause over `inbox_cache`.
 *
 * Both expressions live here, side by side and in one file, because they must
 * agree. `services/inbox.ts` renders from the cache and refreshes from the
 * network (see its header), so "archived replies, prompt 9" has to mean the
 * same set of rows to the server and to SQLite or the list would change shape
 * the moment a refresh landed.
 *
 * **This module is pure** — no `op-sqlite`, no `react-native`, no `expo-*` —
 * for the same reason `reply-wire.ts` is: `vitest.config.ts` can only reach
 * pure modules, and the filter → query mapping is precisely the kind of
 * silent-wrong logic worth pinning. It emits SQL *text and params*; executing
 * them is the service's job.
 */

/** How many replies one feed page pulls. The BFF caps this at 100. */
export const FEED_PAGE_SIZE = 50;

/** Web's threshold, and the BFF's (`q` is `z.string().min(2)`). */
export const SEARCH_MIN_LENGTH = 2;

/** Matches web's `TIMING.SEARCH_DEBOUNCE` — same field, same feel. */
export const SEARCH_DEBOUNCE_MS = 300;

/**
 * Everything the inbox can be narrowed by.
 *
 * A deliberate subset of web's `ReplyFeedFilters`: no `dateFrom`/`dateTo` (web
 * has no UI for them either — they exist only as URL params), and no `order`
 * (there is nothing to order by; see `REPLY_VIEW_OPTIONS`' note, and tech-debt
 * #9 — archived to docs/archive/tech-debt-resolved-2026H1.md).
 */
export interface InboxFilters {
    view: ReplyFeedView;
    /** `null` = every prompt. */
    promptId: string | null;
}

export const DEFAULT_INBOX_FILTERS: InboxFilters = { view: 'live', promptId: null };

/**
 * Stable projection of the filters for a React Query key.
 *
 * React Query deep-equals the key array, so projecting to a fixed key order
 * guards against a caller spreading the filter object and producing a
 * different key shape for the same logical filter. Same trick as web's
 * `replyFeedFilterKey`.
 */
export function inboxFilterKey(filters: InboxFilters): Record<string, unknown> {
    return { view: filters.view, promptId: filters.promptId ?? null };
}

/** `GET /api/v1/replies/feed` for one page. `cursor` null = the newest page. */
export function buildFeedPath(filters: InboxFilters, cursor: string | null): string {
    const params = new URLSearchParams({ limit: String(FEED_PAGE_SIZE) });
    if (cursor) params.set('cursor', cursor);
    if (filters.promptId) params.set('promptId', filters.promptId);
    // `status`/`readStatus` are sent even at their server defaults. The BFF
    // would infer the same values, but an explicit pair means the request says
    // what the picker says, and a future change to a server default can't
    // silently redefine what "Live" shows.
    const { status, readStatus } = replyViewToFilters(filters.view);
    params.set('status', status);
    params.set('readStatus', readStatus);
    return `/replies/feed?${params.toString()}`;
}

/**
 * `GET /api/v1/replies/search`. Takes the same filters as the feed — the BFF
 * shares one predicate between the two routes, so a search inside the
 * "Archived" view really is scoped to archived replies.
 *
 * No `limit`/`cursor`: search is a single bounded scan of the most recent 100
 * replies server-side, not a paginated feed.
 */
export function buildSearchPath(query: string, filters: InboxFilters): string {
    const params = new URLSearchParams({ q: query });
    if (filters.promptId) params.set('promptId', filters.promptId);
    const { status, readStatus } = replyViewToFilters(filters.view);
    params.set('status', status);
    params.set('readStatus', readStatus);
    return `/replies/search?${params.toString()}`;
}

/** A SQL fragment plus its bound parameters — never interpolated by hand. */
export interface SqlPredicate {
    /** `''` when nothing is filtered, otherwise a leading `WHERE`. */
    clause: string;
    params: (string | number)[];
}

/**
 * The same filter, as a predicate over `inbox_cache`.
 *
 * The three columns this reads (`status`, `is_unread`, `prompt_id`) are exactly
 * the three the BFF filters on, which is what lets the cache answer a filtered
 * view without the network. `view: 'all'` and `promptId: null` collapse to an
 * empty clause rather than a tautology, so the unfiltered read stays the same
 * query it has always been.
 */
export function buildFeedWhere(filters: InboxFilters): SqlPredicate {
    const { status, readStatus } = replyViewToFilters(filters.view);
    const conditions: string[] = [];
    const params: (string | number)[] = [];

    if (status !== 'all') {
        conditions.push('status = ?');
        params.push(status);
    }
    // `is_unread` is 0/1, not a boolean — compare against the literal rather
    // than binding, so the index-friendly form is obvious at a glance.
    if (readStatus === 'unread') conditions.push('is_unread = 1');
    if (readStatus === 'read') conditions.push('is_unread = 0');
    if (filters.promptId) {
        conditions.push('prompt_id = ?');
        params.push(filters.promptId);
    }

    return {
        clause: conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '',
        params,
    };
}

/**
 * Reorder cached rows to match a server-supplied id order.
 *
 * `SELECT … WHERE id IN (…)` returns rows in whatever order SQLite likes, but
 * search results are ranked (well, ordered newest-first) by the BFF and that
 * ordering is the answer. Ids with no cached row are skipped rather than
 * yielding holes.
 */
export function orderRowsByIds<T extends { id: string }>(
    rows: readonly T[],
    ids: readonly string[],
): T[] {
    const byId = new Map(rows.map((row) => [row.id, row]));
    const ordered: T[] = [];
    for (const id of ids) {
        const row = byId.get(id);
        if (row) ordered.push(row);
    }
    return ordered;
}
