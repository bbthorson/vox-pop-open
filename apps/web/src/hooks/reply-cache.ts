'use client';

import type { QueryClient, QueryKey } from '@tanstack/react-query';
import type { ReplyView } from 'shared/types/views';

/**
 * Optimistic cache surgery for replies, shared by every reply mutation.
 *
 * A reply is cached in four different shapes across the dashboard, and a
 * mutation that only knows about one of them looks broken to the user:
 *
 * | Key                                  | Shape                                  | Owner              |
 * |--------------------------------------|----------------------------------------|--------------------|
 * | `['replies-feed', filterKey]`        | infinite: `{ pages: [{ items, … }] }`  | the inbox          |
 * | `['reply-search', q, filterKey]`     | `ReplyView[]`                          | inbox search       |
 * | `['replies', promptId, showArchived]`| `ReplyView[]`                          | Prompts tab thread |
 * | `['reply', replyId]`                 | `ReplyView \| null`                    | deep-link fallback |
 *
 * The previous mutation touched `['replies', promptId]` — a key shape nothing
 * writes (the real one has three elements) — and invalidated `['replies']`,
 * which does NOT prefix-match `['replies-feed']`. So archiving from the inbox
 * updated nothing at all.
 *
 * Two rules drive everything here:
 *
 * 1. **Patch, then evict.** Apply the change to the reply wherever it's cached,
 *    then drop it from any cache whose own filter it no longer satisfies. The
 *    filter is readable off the query key, so "archiving a reply while viewing
 *    Live" removes the row, while "…while viewing All" just dims it.
 * 2. **Never fabricate.** We only ever patch or remove. A reply that becomes
 *    eligible for a cache it isn't in (archiving while viewing Archived) is
 *    left to the `onSettled` refetch — inventing a row would mean guessing its
 *    sort position and paging.
 */

/**
 * The statuses a *client* can set. `ReplyRecord.status` also admits
 * `'deleted'`, but nothing in the app writes it — the BFF's status endpoint
 * rejects it — so the cache has no eviction path for it either.
 */
type ReplyStatus = 'live' | 'archived';

interface FeedPage {
    items: ReplyView[];
    nextCursor: string | null;
}

interface InfiniteFeedData {
    pages: FeedPage[];
    pageParams: unknown[];
}

/** Every cache entry a mutation touched, for exact rollback on failure. */
export type ReplyCacheSnapshot = Array<[QueryKey, unknown]>;

/** Query-key prefixes holding reply data. Order is irrelevant; coverage isn't. */
const REPLY_CACHE_PREFIXES: QueryKey[] = [
    ['replies-feed'],
    ['reply-search'],
    ['replies'],
    ['reply'],
];

/**
 * Snapshot every reply cache before an optimistic write.
 *
 * Note `['reply']` does not prefix-match `['reply-search', …]` — React Query
 * compares key elements, and `'reply' !== 'reply-search'` — so these four
 * prefixes select disjoint sets.
 */
export function snapshotReplyCaches(queryClient: QueryClient): ReplyCacheSnapshot {
    return REPLY_CACHE_PREFIXES.flatMap((queryKey) =>
        queryClient.getQueriesData({ queryKey }),
    );
}

/** Restore a snapshot verbatim. Used from `onError`. */
export function restoreReplyCaches(
    queryClient: QueryClient,
    snapshot: ReplyCacheSnapshot,
): void {
    for (const [key, data] of snapshot) {
        queryClient.setQueryData(key, data);
    }
}

/** Mark every reply cache stale so the server's version wins once settled. */
export function invalidateReplyCaches(queryClient: QueryClient): void {
    for (const queryKey of REPLY_CACHE_PREFIXES) {
        queryClient.invalidateQueries({ queryKey });
    }
}

/**
 * `status` filter carried on a `['replies-feed', …]` / `['reply-search', …]`
 * key. `'all'` (or a malformed key) means "never evict on status".
 */
function viewStatusOf(filterKey: unknown): ReplyStatus | 'all' | null {
    if (typeof filterKey !== 'object' || filterKey === null) return null;
    const status = (filterKey as { status?: unknown }).status;
    return status === 'live' || status === 'archived' || status === 'all' ? status : null;
}

/** True when a reply at `next` status no longer belongs in a `view` list. */
function evictedByStatus(view: ReplyStatus | 'all' | null, next: ReplyStatus): boolean {
    if (view === null || view === 'all') return false;
    return view !== next;
}

function withStatus(reply: ReplyView, status: ReplyStatus): ReplyView {
    return { ...reply, record: { ...reply.record, status } };
}

/**
 * Apply a status change across every reply cache, optimistically.
 *
 * Call `snapshotReplyCaches` first if you need rollback.
 */
export function applyReplyStatusToCaches(
    queryClient: QueryClient,
    replyId: string,
    status: ReplyStatus,
): void {
    // ── Inbox feed (infinite query) ──────────────────────────────────────────
    for (const [key, data] of queryClient.getQueriesData<InfiniteFeedData>({
        queryKey: ['replies-feed'],
    })) {
        if (!data?.pages) continue;
        const evict = evictedByStatus(viewStatusOf(key[1]), status);
        queryClient.setQueryData<InfiniteFeedData>(key, {
            ...data,
            pages: data.pages.map((page) => ({
                ...page,
                items: evict
                    ? page.items.filter((r) => r.record.id !== replyId)
                    : page.items.map((r) => (r.record.id === replyId ? withStatus(r, status) : r)),
            })),
        });
    }

    // ── Inbox search results (flat array; filter lives at key[2]) ────────────
    for (const [key, data] of queryClient.getQueriesData<ReplyView[]>({
        queryKey: ['reply-search'],
    })) {
        if (!Array.isArray(data)) continue;
        const evict = evictedByStatus(viewStatusOf(key[2]), status);
        queryClient.setQueryData<ReplyView[]>(
            key,
            evict
                ? data.filter((r) => r.record.id !== replyId)
                : data.map((r) => (r.record.id === replyId ? withStatus(r, status) : r)),
        );
    }

    // ── Prompts-tab thread list: ['replies', promptId, showArchived] ─────────
    // Here the "view" is a boolean, not a status enum: `showArchived === false`
    // is equivalent to a Live-only view.
    for (const [key, data] of queryClient.getQueriesData<ReplyView[]>({
        queryKey: ['replies'],
    })) {
        if (!Array.isArray(data)) continue;
        const showArchived = key[2] === true;
        const evict = !showArchived && status === 'archived';
        queryClient.setQueryData<ReplyView[]>(
            key,
            evict
                ? data.filter((r) => r.record.id !== replyId)
                : data.map((r) => (r.record.id === replyId ? withStatus(r, status) : r)),
        );
    }

    // ── Single-reply deep-link cache ────────────────────────────────────────
    // Always a patch, never an eviction: archiving doesn't make a reply
    // unreachable, and the open detail pane is what confirms the action landed.
    const singleKey: QueryKey = ['reply', replyId];
    const single = queryClient.getQueryData<ReplyView | null>(singleKey);
    if (single) {
        queryClient.setQueryData<ReplyView | null>(singleKey, withStatus(single, status));
    }
}

/**
 * `readStatus` filter carried on a feed / search query key. `'all'` (or a
 * malformed key) means "never evict on read-state".
 */
function viewReadStatusOf(filterKey: unknown): 'read' | 'unread' | 'all' | null {
    if (typeof filterKey !== 'object' || filterKey === null) return null;
    const readStatus = (filterKey as { readStatus?: unknown }).readStatus;
    return readStatus === 'read' || readStatus === 'unread' || readStatus === 'all'
        ? readStatus
        : null;
}

/**
 * Flip a reply's read state across every cache, optimistically. `isRead`
 * defaults to true (the mark-on-select path); pass false for the explicit
 * "mark unread" undo.
 *
 * Deliberately **not** evicting from the Unread view in either direction.
 * Marking-on-select would otherwise yank the row you just clicked out from
 * under the detail pane you're reading. The row stays, un-bolds in place, and
 * disappears on the next refetch, which is the behaviour every mail client has
 * settled on. Marking unread is the same story mirrored: the row re-bolds where
 * it is rather than teleporting into a Read-filtered view it doesn't belong in.
 */
export function applyReplyReadToCaches(
    queryClient: QueryClient,
    replyId: string,
    isRead = true,
): void {
    const setRead = (r: ReplyView): ReplyView =>
        r.record.id === replyId && r.isRead !== isRead ? { ...r, isRead } : r;

    for (const [key, data] of queryClient.getQueriesData<InfiniteFeedData>({
        queryKey: ['replies-feed'],
    })) {
        if (!data?.pages) continue;
        // `viewReadStatusOf` is read only to document the decision above — a
        // read-filtered view is patched in place, not filtered.
        void viewReadStatusOf(key[1]);
        queryClient.setQueryData<InfiniteFeedData>(key, {
            ...data,
            pages: data.pages.map((page) => ({ ...page, items: page.items.map(setRead) })),
        });
    }

    for (const [key, data] of queryClient.getQueriesData<ReplyView[]>({
        queryKey: ['reply-search'],
    })) {
        if (!Array.isArray(data)) continue;
        queryClient.setQueryData<ReplyView[]>(key, data.map(setRead));
    }

    for (const [key, data] of queryClient.getQueriesData<ReplyView[]>({
        queryKey: ['replies'],
    })) {
        if (!Array.isArray(data)) continue;
        queryClient.setQueryData<ReplyView[]>(key, data.map(setRead));
    }

    const singleKey: QueryKey = ['reply', replyId];
    const single = queryClient.getQueryData<ReplyView | null>(singleKey);
    if (single && single.isRead !== isRead) {
        // The FUNCTIONAL updater, not an object literal, and that is a type
        // requirement rather than a style preference.
        //
        // `setQueryData`'s second parameter is
        // `Updater<NoInfer<T | undefined>, NoInfer<T | undefined>>`. Passing an
        // object literal makes TypeScript match it against that union member by
        // member, and under `NoInfer` it cannot, so it falls through to the
        // `undefined` member and reports the genuinely baffling
        // "Type 'boolean' is not assignable to type 'undefined'" against
        // `isRead`. The callback form is checked on its RETURN type instead,
        // which resolves cleanly.
        //
        // Surfaced by @tanstack/react-query 5.102, which added the `NoInfer`
        // wrapper; the object-literal form compiled fine before it. The
        // alternative fix is a cast, which this repo does not allow.
        queryClient.setQueryData<ReplyView | null>(singleKey, (prev) =>
            prev ? { ...prev, isRead } : prev,
        );
    }
}

/**
 * Write a reply's saved notes into every cache, after the PATCH succeeds.
 *
 * Not optimistic: `NotesField` already shows what was typed, so the cache only
 * has to agree once the server does. Without this the notes lived nowhere but
 * the field — it is keyed by reply, so opening another reply and coming back
 * re-seeded it from the stale cached `notes` and showed the note as gone (and
 * typing again would have overwritten the saved copy).
 */
export function applyReplyNotesToCaches(
    queryClient: QueryClient,
    replyId: string,
    notes: string,
): void {
    const setNotes = (r: ReplyView): ReplyView =>
        r.record.id === replyId && r.notes !== notes ? { ...r, notes } : r;

    for (const [key, data] of queryClient.getQueriesData<InfiniteFeedData>({
        queryKey: ['replies-feed'],
    })) {
        if (!data?.pages) continue;
        queryClient.setQueryData<InfiniteFeedData>(key, {
            ...data,
            pages: data.pages.map((page) => ({ ...page, items: page.items.map(setNotes) })),
        });
    }

    for (const prefix of [['reply-search'], ['replies']]) {
        for (const [key, data] of queryClient.getQueriesData<ReplyView[]>({ queryKey: prefix })) {
            if (!Array.isArray(data)) continue;
            queryClient.setQueryData<ReplyView[]>(key, data.map(setNotes));
        }
    }

    // Functional updater for the same `NoInfer` reason as in
    // `applyReplyReadToCaches`.
    queryClient.setQueryData<ReplyView | null>(['reply', replyId], (prev) =>
        prev ? setNotes(prev) : prev,
    );
}

/**
 * Propagate a viewer-saved person display name across every cached reply view
 * authored by `targetUid`, so renaming a person on the Relationships tab
 * immediately updates the Inbox list, search results, prompt thread replies,
 * and open reply detail pane without requiring a refetch.
 */
export function applyViewerDisplayNameToReplyCaches(
    queryClient: QueryClient,
    targetUid: string,
    displayName: string,
): void {
    const nextName = displayName.trim() || undefined;
    const setName = (r: ReplyView): ReplyView => {
        const matchesAuthor = r.author.id === targetUid || r.record.authorId === targetUid;
        if (!matchesAuthor || r.viewerDisplayName === nextName) return r;
        return { ...r, viewerDisplayName: nextName };
    };

    for (const [key, data] of queryClient.getQueriesData<InfiniteFeedData>({
        queryKey: ['replies-feed'],
    })) {
        if (!data?.pages) continue;
        queryClient.setQueryData<InfiniteFeedData>(key, {
            ...data,
            pages: data.pages.map((page) => ({ ...page, items: page.items.map(setName) })),
        });
    }

    for (const prefix of [['reply-search'], ['replies']]) {
        for (const [key, data] of queryClient.getQueriesData<ReplyView[]>({ queryKey: prefix })) {
            if (!Array.isArray(data)) continue;
            queryClient.setQueryData<ReplyView[]>(key, data.map(setName));
        }
    }

    for (const [key, data] of queryClient.getQueriesData<ReplyView | null>({
        queryKey: ['reply'],
    })) {
        if (!data) continue;
        const updated = setName(data);
        if (updated !== data) {
            queryClient.setQueryData<ReplyView | null>(key, () => updated);
        }
    }
}

/** True when this reply is cached anywhere and still unread. */
export function isReplyUnreadInCaches(queryClient: QueryClient, replyId: string): boolean {
    for (const [, data] of queryClient.getQueriesData<InfiniteFeedData>({
        queryKey: ['replies-feed'],
    })) {
        for (const page of data?.pages ?? []) {
            const hit = page.items.find((r) => r.record.id === replyId);
            if (hit) return !hit.isRead;
        }
    }
    const single = queryClient.getQueryData<ReplyView | null>(['reply', replyId]);
    if (single) return !single.isRead;
    return false;
}
