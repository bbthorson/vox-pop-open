import { z } from '@hono/zod-openapi';
import type { Context } from 'hono';
import { callAntiphonyJson } from './antiphony-client.js';
import { postIdFromUri, type AntiphonyPostView } from './antiphony-post-view.js';
import { composeRepliesForView, type ComposedReplyView } from './composed-reply-view.js';
import { errorEnvelope } from './error-envelope.js';

/** Same alias `reply-ownership.ts` uses: what `errorEnvelope` and Antiphony relays produce. */
type ErrorEnvelope = ReturnType<typeof errorEnvelope>;

/**
 * The viewer's inbox as a filtered, cursor-paginated read: every reply whose
 * thread root the viewer authored, composed with the owner-tier private cluster.
 *
 * Lifted out of `rest/replies.ts` so the inbox feed (`GET /replies/feed`) and
 * the bulk export (`GET /exports/replies`) page through the same set the same
 * way. Two routes with two fill loops would drift on exactly the cursor rules
 * below, and a drifted export silently skips or repeats replies.
 */

// ---------------------------------------------------------------------------
// Shared app-layer reply filters (feed + search + export)
// ---------------------------------------------------------------------------
//
// promptId / status / readStatus / date are app-layer enrichment the BFF owns —
// NONE exist on Antiphony's `GET /posts` (its only params are kind / rootAuthor /
// limit / cursor, verified against the live spec 2026-07-17). They can therefore
// only be applied in-process, AFTER composition lifts the enrichment cluster.
// The feed and search routes share BOTH the query schema and the predicate so
// the two can't drift — the exact drift that shipped in F7 H (#732): the feed
// silently dropped every filter (Zod strips unknown keys) while search honored
// them, so the filter bar worked only while a search was typed.
//
// `order`/sort is deliberately absent: Antiphony has no order param, and forward
// cursor pagination over a newest-first feed can't yield oldest-first without
// draining the whole set — so it is not implementable at the BFF and the UI
// control was removed pending Antiphony support (see tech-debt #9, archived to
// docs/archive/tech-debt-resolved-2026H1.md).

export const ReplyFilterQuerySchema = z.object({
    promptId: z.string().optional().openapi({
        description: "Scope to one prompt — matches the reply's thread ROOT, not its direct parent",
    }),
    status: z.enum(['live', 'archived', 'all']).default('live').openapi({
        description: 'Inbox status (default live — archived replies are hidden unless asked for)',
    }),
    readStatus: z.enum(['all', 'read', 'unread']).default('all').openapi({
        description: 'Read-state filter (default all)',
    }),
    // `!v` — not `v === undefined`. A UI clearing a date picker sends the param as
    // an EMPTY STRING, and `Date.parse('')` is NaN, so a strict check turns
    // "I removed my date filter" into a 400. An empty bound is an absent bound.
    dateFrom: z
        .string()
        .optional()
        .refine((v) => !v || !Number.isNaN(Date.parse(v)), { message: 'Invalid dateFrom' }),
    dateTo: z
        .string()
        .optional()
        .refine((v) => !v || !Number.isNaN(Date.parse(v)), { message: 'Invalid dateTo' }),
});

// Derive the non-date filters straight from the schema so the predicate's types
// can't drift from it; the dates arrive pre-parsed as epoch-ms bounds (null = open).
export type ReplyFilterParams = Pick<z.infer<typeof ReplyFilterQuerySchema>, 'promptId' | 'status' | 'readStatus'> & {
    from: number | null;
    to: number | null;
};

/** Turn the validated query into the predicate's params (dates → epoch-ms bounds). */
export function toReplyFilterParams(q: {
    promptId?: string;
    status: ReplyFilterParams['status'];
    readStatus: ReplyFilterParams['readStatus'];
    dateFrom?: string;
    dateTo?: string;
}): ReplyFilterParams {
    return {
        promptId: q.promptId,
        status: q.status,
        readStatus: q.readStatus,
        from: q.dateFrom ? Date.parse(q.dateFrom) : null,
        to: q.dateTo ? Date.parse(q.dateTo) : null,
    };
}

/**
 * The shared app-layer filter predicate for the feed, search and export routes.
 * Text (`q`) is deliberately NOT handled here — it's search-only; search calls
 * this AND its own transcript check. `promptId` matches the reply's thread ROOT
 * (`record.reply.root`), not its direct parent: a reply-to-a-reply still belongs
 * to the prompt that started the thread.
 */
export function matchesReplyFilters(r: ComposedReplyView, f: ReplyFilterParams): boolean {
    if (f.status !== 'all' && r.status !== f.status) return false;
    if (f.readStatus === 'read' && !r.isRead) return false;
    if (f.readStatus === 'unread' && r.isRead) return false;
    if (f.promptId) {
        const rootUri = r.record.reply?.root?.uri;
        if (!rootUri || postIdFromUri(rootUri) !== f.promptId) return false;
    }
    if (f.from !== null || f.to !== null) {
        // `record.createdAt` is TYPED as a Date but arrives as a raw ISO STRING at
        // runtime — `callAntiphonyJson` only `JSON.parse`s the upstream body and
        // `composeReplyViews` spreads it through without the schema transform, so
        // the value is never coerced. `new Date(...)` normalizes both shapes;
        // calling `.getTime()` on the bare string would throw. A malformed date
        // yields NaN, and NaN comparisons are always false, so a bad row passes
        // the filter (lenient) rather than crashing the whole request.
        const at = new Date(r.record.createdAt).getTime();
        if (f.from !== null && at < f.from) return false;
        if (f.to !== null && at > f.to) return false;
    }
    return true;
}

export interface ReplyEnrichmentFilterParams {
    sentiment?: 'Positive' | 'Negative' | 'Neutral';
    energyLevel?: 'High' | 'Low' | 'Neutral';
    minEngagementScore?: number;
}

/**
 * Optional Clef AI-enrichment filter predicate (used by MCP `search_replies`).
 * Replies without a score never match a requested score filter.
 */
export function matchesReplyEnrichmentFilters(
    r: ComposedReplyView,
    f: ReplyEnrichmentFilterParams,
): boolean {
    if (f.sentiment !== undefined && r.sentiment !== f.sentiment) return false;
    if (f.energyLevel !== undefined && r.energyLevel !== f.energyLevel) return false;
    if (
        f.minEngagementScore !== undefined &&
        (r.engagementScore === undefined || r.engagementScore < f.minEngagementScore)
    ) {
        return false;
    }
    return true;
}

// ---------------------------------------------------------------------------
// The fill loop
// ---------------------------------------------------------------------------

// How many upstream pages the fill loop will scan before giving up and handing
// the client a cursor to continue from. Bounds worst-case latency when a filter
// is highly selective (e.g. one archived reply buried deep in a live inbox).
const MAX_FEED_UPSTREAM_PAGES = 5;

export type InboxPageResult =
    | { ok: true; items: ComposedReplyView[]; nextCursor: string | null }
    | { ok: false; status: number; errorBody: ErrorEnvelope };

/**
 * Read one filtered page of the viewer's inbox, newest first.
 *
 * Antiphony has no app-layer filter params, so filtering happens AFTER the
 * upstream read. A page of 20 can shrink to 2 (or 0 while more remain), so we
 * fill server-side: pull upstream pages until we have `limit` matches or the
 * inbox is exhausted, capped so latency stays bounded. Fetch `limit` per
 * upstream page so the common no-filter case is a single round-trip.
 *
 * `nextCursor` is null IFF the inbox is exhausted.
 */
export async function readInboxPage(
    c: Context,
    uid: string,
    opts: { limit: number; cursor?: string; filters: ReplyFilterParams },
): Promise<InboxPageResult> {
    const { limit, filters } = opts;
    const matches: ComposedReplyView[] = [];
    let upstreamCursor: string | undefined = opts.cursor;
    let lastExaminedId: string | null = null;
    let upstreamExhausted = false;

    for (let page = 0; page < MAX_FEED_UPSTREAM_PAGES && matches.length < limit; page++) {
        const qs = new URLSearchParams({ rootAuthor: uid, limit: String(limit) });
        if (upstreamCursor) qs.set('cursor', upstreamCursor);

        const result = await callAntiphonyJson<{ items: AntiphonyPostView[]; nextCursor: string | null }>(
            c,
            'GET',
            `/api/v1/posts?${qs.toString()}`,
            { actingActor: uid },
        );
        if (!result.ok || !result.data) {
            return {
                ok: false,
                status: result.status,
                errorBody: result.errorBody ?? errorEnvelope(c, 'Antiphony upstream error'),
            };
        }

        // The feed query is `rootAuthor=<viewer>`, so every reply's thread root is
        // the viewer's own prompt — owner-tier by construction.
        const composed = await composeRepliesForView(result.data.items, { isRootAuthor: true });

        let examined = 0;
        for (const r of composed) {
            examined++;
            // Antiphony's cursor is "the last reply id from the prior page", so a
            // post id is a valid cursor. Track the last id we actually looked at
            // (matched OR rejected) — resuming from here can neither skip a reply
            // nor re-serve one.
            lastExaminedId = postIdFromUri(r.uri);
            if (matchesReplyFilters(r, filters)) {
                matches.push(r);
                if (matches.length >= limit) break;
            }
        }

        const wholePageConsumed = examined === composed.length;
        // Exhaustion is only real when we drained the WHOLE page and upstream
        // reports no more. If we stopped mid-page (limit hit), the page's tail is
        // unread, so upstream is NOT exhausted from our position.
        if (wholePageConsumed && result.data.nextCursor === null) {
            upstreamExhausted = true;
            break;
        }
        if (matches.length >= limit) break;
        upstreamCursor = result.data.nextCursor ?? undefined;
        // Defensive: a non-exhausted page reporting no cursor would loop forever.
        if (!upstreamCursor) {
            upstreamExhausted = true;
            break;
        }
    }

    // Cursor rule: null IFF the inbox is exhausted — the one signal that ends the
    // client's infinite scroll. If the page cap tripped with matches still to
    // find, upstream is NOT exhausted, so return the last examined id and let the
    // client scroll on (the set stays complete, just unevenly paged).
    const nextCursor = upstreamExhausted ? null : lastExaminedId;
    return { ok: true, items: matches.slice(0, limit), nextCursor };
}
