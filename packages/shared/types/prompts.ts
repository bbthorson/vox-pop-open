/**
 * Prompts — the product decisions the prompt-list surfaces share.
 *
 * Born in `apps/web` (the `PROMPT_SORT_OPTIONS` block in
 * `src/config/dashboard-controls.ts` and the sort/filter `useMemo` inside
 * `PromptListPanel.tsx`) and moved here to sit beside `types/people.ts` and
 * `types/replies.ts`, which already hold the same thing for their own lists.
 * It was the last of the three option lists still local to apps/web.
 *
 * The reasoning is theirs: **two copies of a product decision is two answers.**
 * `apps/mobile` has a prompts screen with no controls on it yet; when it grows
 * them it reads these rather than re-deriving what "Most replies" means.
 *
 * Pure TypeScript, no Zod: these are rules over shapes that `types/views.ts`
 * already validates.
 */

// ── Sort ─────────────────────────────────────────────────────────────────────

export type PromptSortKey = 'lastReply' | 'created' | 'replies' | 'engagement';

/**
 * Ordering choices for a prompt list.
 *
 * "Highest engagement" was removed once because it sorted on
 * `analytics.avgEngagementScore` before any read populated it: every prompt
 * compared equal and the control silently did nothing. It came back with the
 * F4 rollup, which the BFF now composes on the owner's own prompt list.
 * Prompts with no score sort last, not as zero.
 */
export const PROMPT_SORT_OPTIONS: readonly { value: PromptSortKey; label: string }[] = [
    { value: 'lastReply', label: 'Recent activity' },
    { value: 'created', label: 'Newest' },
    { value: 'replies', label: 'Most replies' },
    { value: 'engagement', label: 'Highest engagement' },
];

export const DEFAULT_PROMPT_SORT: PromptSortKey = 'lastReply';

/** What ordering a prompt needs, projected by the caller. */
export interface PromptSortFields {
    /** Epoch ms of the newest reply, or 0/undefined when there are none. */
    lastReplyAtMs?: number;
    /** Epoch ms the prompt was created. */
    createdAtMs: number;
    replyCount: number;
    /** Mean 1–10 engagement score; null/undefined when no reply is scored. */
    avgEngagementScore?: number | null;
}

/** Comparator for {@link PROMPT_SORT_OPTIONS}. Descending in every direction. */
export function comparePromptsBy(
    sortBy: PromptSortKey,
    a: PromptSortFields,
    b: PromptSortFields,
): number {
    switch (sortBy) {
        case 'replies':
            return b.replyCount - a.replyCount;
        case 'lastReply':
            return (b.lastReplyAtMs ?? 0) - (a.lastReplyAtMs ?? 0);
        case 'engagement':
            // Unscored sorts below every score, including 1.0 — "no data" is
            // not "the worst".
            return (b.avgEngagementScore ?? -1) - (a.avgEngagementScore ?? -1);
        case 'created':
        default:
            return b.createdAtMs - a.createdAtMs;
    }
}

// ── Status filter ────────────────────────────────────────────────────────────

export type PromptStatusFilter = 'live' | 'archived' | 'all';

/**
 * Which prompts are shown.
 *
 * The list renders archived prompts inline — dimmed, with a badge — and before
 * this there was no way to hide them or to go looking for one. The Inbox has had
 * the equivalent control (`REPLY_VIEW_OPTIONS`) all along; this is the Prompts
 * tab catching up.
 *
 * `deleted` is not a choice: a soft-deleted prompt is not a view the creator
 * asked for, and {@link matchesPromptStatus} excludes it from `all`.
 */
export const PROMPT_STATUS_OPTIONS: readonly { value: PromptStatusFilter; label: string }[] = [
    { value: 'live', label: 'Live' },
    { value: 'archived', label: 'Archived' },
    { value: 'all', label: 'All' },
];

export const DEFAULT_PROMPT_STATUS: PromptStatusFilter = 'live';

/**
 * Does this prompt belong in the chosen view?
 *
 * `all` means "live and archived", never deleted — see the note on
 * {@link PROMPT_STATUS_OPTIONS}.
 */
export function matchesPromptStatus(
    filter: PromptStatusFilter,
    status: 'live' | 'archived' | 'deleted',
): boolean {
    if (status === 'deleted') return false;
    if (filter === 'all') return true;
    return status === filter;
}

// ── Search ───────────────────────────────────────────────────────────────────

/**
 * Does this prompt match a search box?
 *
 * Matches the title **and the description**. Title-only was the old rule, and it
 * made the box quietly weaker than the one two tabs over: the description is
 * where a creator puts the context that makes a prompt findable, and searching
 * what is on screen without searching what is behind it is a worse failure than
 * no search at all — the result looks authoritative and is not.
 *
 * An empty query matches everything, so callers can pass the raw input. Client
 * side and unthrottled by design: the prompt list is already fully loaded, so
 * unlike the Inbox's transcript search there is no request to spend and no
 * reason for a minimum length.
 */
export function matchesPromptQuery(
    query: string,
    fields: { title?: string | null; description?: string | null },
): boolean {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
        (fields.title ?? '').toLowerCase().includes(q) ||
        (fields.description ?? '').toLowerCase().includes(q)
    );
}

// ── URL params ───────────────────────────────────────────────────────────────

/**
 * Parse a sort value off a URL. Returns the default for anything unrecognized,
 * because the argument is a query parameter — untrusted input from a link, not a
 * developer's literal — and an unknown one is a list to render, not a crash.
 */
export function promptSortFromParam(raw: string | null | undefined): PromptSortKey {
    return PROMPT_SORT_OPTIONS.some((o) => o.value === raw)
        ? (raw as PromptSortKey)
        : DEFAULT_PROMPT_SORT;
}

/** Parse a status filter off a URL. Same contract as {@link promptSortFromParam}. */
export function promptStatusFromParam(raw: string | null | undefined): PromptStatusFilter {
    return PROMPT_STATUS_OPTIONS.some((o) => o.value === raw)
        ? (raw as PromptStatusFilter)
        : DEFAULT_PROMPT_STATUS;
}
