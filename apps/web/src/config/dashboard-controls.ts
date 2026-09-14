/**
 * Per-tab descriptors for the `PanelFilter` pickers in each panel's header —
 * the sort options (People, Prompts) and filter/view options (Replies) each
 * dashboard tab exposes. Centralized here so the tabs render a consistent control set and the
 * option lists live in one place. The sort/filter *logic* stays in each panel;
 * these are just the value/label pairs.
 */

// ── People ───────────────────────────────────────────────────────────────────
// Re-exported rather than declared, for the same reason as the replies view
// options below: apps/mobile grew the same Relationships sort control, and the
// option list travels with `personLabel` and the comparator in
// `@vox-pop/shared/types/people`. Every existing import site keeps working.
export type { PeopleSortKey } from 'shared/types/people';
export { PEOPLE_SORT_OPTIONS } from 'shared/types/people';

// ── Prompts ──────────────────────────────────────────────────────────────
// Re-exported rather than declared, closing the last gap in the pattern the
// People and Replies blocks already follow: the option lists, the comparator,
// the status rule and the match rule all live in
// `@vox-pop/shared/types/prompts` now. Every existing import site keeps working.
//
// Note what is NOT here any more: `engagement`. It sorted on
// `analytics.avgEngagementScore`, which no composed read populates, so every
// prompt compared equal and the option did nothing. See that module's note.
export type { PromptSortKey, PromptStatusFilter } from 'shared/types/prompts';
export {
    DEFAULT_PROMPT_SORT,
    DEFAULT_PROMPT_STATUS,
    PROMPT_SORT_OPTIONS,
    PROMPT_STATUS_OPTIONS,
} from 'shared/types/prompts';

// ── Replies (view filter) ────────────────────────────────────────────────────
// Re-exported rather than declared: the option list and the view ↔ (status,
// readStatus) mapping moved to `@vox-pop/shared/types/replies` when apps/mobile
// grew the same picker. apps/mobile cannot import from apps/web, and two copies
// of a product decision is two answers. The re-export keeps every existing
// `@/config/dashboard-controls` import site working.
export type { ReplyFeedView } from 'shared/types/replies';
export { REPLY_VIEW_OPTIONS } from 'shared/types/replies';

// ── Replies (sort) ───────────────────────────────────────────────────────────
// No sort options: the Replies feed can only be served newest-first today, so
// there is nothing to choose between. See tech-debt #9, archived to
// docs/archive/tech-debt-resolved-2026H1.md — when Antiphony's
// `GET /posts` learns an `order` param, add the newest/oldest pair back here
// (typed `value: ReplyFeedOrder` from `reply-feed-key`).
