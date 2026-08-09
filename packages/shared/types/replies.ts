/**
 * The replies-feed **view filter** — the one "what's shown" control the inbox
 * exposes, shared by the web dashboard and the mobile Inbox tab.
 *
 * The BFF's `/api/v1/replies/feed` and `/replies/search` both take an
 * orthogonal `status` × `readStatus` pair. Every client collapses that matrix
 * into a single 4-option picker, because the useful combinations are few and a
 * two-dropdown matrix reads as a database query rather than an inbox. That
 * collapse is a *product* decision with no server-side expression, so — like
 * the voicemail fallback rules next door in `voicemail.ts` — it has to be
 * stated once or two clients will invent two answers.
 *
 * What lives here is the option list and the view ↔ (status, readStatus)
 * mapping. The wire params stay wire params: each client still builds its own
 * query string, because the transports differ.
 *
 * These started in `apps/web/src/config/dashboard-controls.ts`. Porting the
 * filter to mobile was the moment to move rather than copy — apps/mobile
 * cannot import from apps/web at all (nor should it; that would invert the
 * dependency graph), and `@vox-pop/shared/types/*` is explicitly importable
 * under mobile's import firewall.
 */

/** The BFF's inbox-status filter. `all` spans live + archived. */
export type ReplyFeedStatus = 'live' | 'archived' | 'all';

/** The BFF's read-state filter. */
export type ReplyFeedReadState = 'all' | 'read' | 'unread';

/**
 * The composed view — one of four canonical (status, readStatus) combinations.
 *
 * Named `ReplyFeedView` (not `ReplyView`) to avoid colliding with the reply
 * *entity* view type `ReplyView` in `./views`.
 */
export type ReplyFeedView = 'unread' | 'live' | 'archived' | 'all';

/** One picker entry. Structurally satisfies both clients' option types. */
export interface ReplyViewOption {
    value: ReplyFeedView;
    label: string;
}

/**
 * The picker's options, in display order.
 *
 * Deliberately NOT paired with a sort control: the feed can only be served
 * newest-first today. Antiphony's `GET /posts` has no `order` param, and
 * forward cursor pagination over a newest-first feed cannot yield oldest-first
 * without draining the whole inbox — so it is not implementable at the BFF and
 * a toggle here would be dead UI. See tech-debt #9, archived to
 * docs/archive/tech-debt-resolved-2026H1.md.
 */
export const REPLY_VIEW_OPTIONS: readonly ReplyViewOption[] = [
    { value: 'unread', label: 'Unread' },
    { value: 'live', label: 'Live' },
    { value: 'archived', label: 'Archived' },
    { value: 'all', label: 'All' },
];

/** The (status, readStatus) pair a view expands to. */
export interface ReplyFeedStatusFilters {
    status: ReplyFeedStatus;
    readStatus: ReplyFeedReadState;
}

/**
 * Expand a view into the filter pair the API takes.
 *
 * `unread` means *unread and still in the inbox* — an unread reply you already
 * archived is not something the "Unread" view should drag back out.
 */
export function replyViewToFilters(view: ReplyFeedView): ReplyFeedStatusFilters {
    switch (view) {
        case 'unread':
            return { status: 'live', readStatus: 'unread' };
        case 'archived':
            return { status: 'archived', readStatus: 'all' };
        case 'all':
            return { status: 'all', readStatus: 'all' };
        case 'live':
        default:
            return { status: 'live', readStatus: 'all' };
    }
}

/**
 * Collapse a filter pair back onto the view the picker should show.
 *
 * Not a total inverse, and can't be: the API accepts nine (status, readStatus)
 * combinations and the picker offers four. Web lets power users reach any
 * combination via `?status=&readStatus=` URL params, so an off-menu pair has to
 * resolve to *something* — the nearest view by status wins, and the picker then
 * reads as approximately right rather than blank.
 */
export function replyViewFromFilters(filters: ReplyFeedStatusFilters): ReplyFeedView {
    if (filters.status === 'live' && filters.readStatus === 'unread') return 'unread';
    if (filters.status === 'archived') return 'archived';
    if (filters.status === 'all') return 'all';
    return 'live';
}
