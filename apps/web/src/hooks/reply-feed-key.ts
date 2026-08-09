/**
 * Server-safe shared cache-key helper for the replies feed.
 *
 * Extracted from `use-reply-feed.ts` (which is a `'use client'` module) so
 * the dashboard's server component can compute the same React Query cache
 * key as the client hook during SSR hydration. Calling any export from a
 * `'use client'` module from server code triggers Next.js's client-boundary
 * enforcement and throws — that crash on `dashboard/page.tsx` was the cause
 * of the post-#459 production RSC error (digest 1539311615).
 *
 * Keep this module free of any client-only imports (`react`, `@tanstack/*`,
 * `next/navigation`, etc.) so it stays importable from both sides of the
 * server/client boundary. Pure value helpers + type aliases only.
 */

import type { ReplyFeedReadState, ReplyFeedStatus } from 'shared/types/replies';

// Aliases, not re-declarations: the unions are the shared contract these
// filters are built from (`shared/types/replies`, which also owns the composed
// view picker both clients render). Keeping the local names means no churn at
// the ~dozen import sites that already say `FeedStatusFilter`.
export type FeedStatusFilter = ReplyFeedStatus;
export type FeedReadFilter = ReplyFeedReadState;
/** createdAt sort direction for the feed. `newest` is the default everywhere. */
export type ReplyFeedOrder = 'newest' | 'oldest';

export interface ReplyFeedFilters {
    promptId?: string | null;
    status: FeedStatusFilter;
    readStatus: FeedReadFilter;
    /**
     * Sort direction. Optional so server-side callers (`dashboard/page.tsx`)
     * that don't pass it still produce the same cache key as the client's
     * default — `replyFeedFilterKey` normalizes `undefined` → `'newest'`.
     */
    order?: ReplyFeedOrder;
    dateFrom?: Date | null;
    dateTo?: Date | null;
}

/**
 * Stable cache-key projection of the filter object. React Query deep-equals
 * the queryKey array, so we project to a plain object whose keys are always
 * in the same order — guards against e.g. a caller spreading the filter and
 * accidentally producing a different key shape for the same logical filter.
 */
export function replyFeedFilterKey(f: ReplyFeedFilters) {
    return {
        promptId: f.promptId ?? null,
        status: f.status,
        readStatus: f.readStatus,
        order: f.order ?? 'newest',
        dateFrom: f.dateFrom?.toISOString() ?? null,
        dateTo: f.dateTo?.toISOString() ?? null,
    };
}
