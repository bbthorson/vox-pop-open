import type { ListControlOption } from '@/components/layout/ListControls';

/**
 * Per-tab descriptors for the shared `ListControls` bar — the sort options
 * (People, Performance) and filter/view options (Replies) each dashboard tab
 * exposes. Centralized here so the tabs render a consistent control set and the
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

// ── Performance ──────────────────────────────────────────────────────────────
export type PerformanceSortKey = 'lastReply' | 'created' | 'replies' | 'engagement';
export const PERFORMANCE_SORT_OPTIONS: readonly (ListControlOption & { value: PerformanceSortKey })[] = [
    { value: 'lastReply', label: 'Recent activity' },
    { value: 'created', label: 'Newest' },
    { value: 'replies', label: 'Most replies' },
    { value: 'engagement', label: 'Highest engagement' },
];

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
