import type { ListControlOption } from '@/components/layout/ListControls';

/**
 * Per-tab descriptors for the shared `ListControls` bar — the sort options
 * (People, Performance) and filter/view options (Replies) each dashboard tab
 * exposes. Centralized here so the tabs render a consistent control set and the
 * option lists live in one place. The sort/filter *logic* stays in each panel;
 * these are just the value/label pairs.
 */

// ── People ───────────────────────────────────────────────────────────────────
export type PeopleSortKey = 'recent' | 'replies' | 'name';
export const PEOPLE_SORT_OPTIONS: readonly (ListControlOption & { value: PeopleSortKey })[] = [
    { value: 'recent', label: 'Recent' },
    { value: 'replies', label: 'Most Active' },
    { value: 'name', label: 'Name' },
];

// ── Performance ──────────────────────────────────────────────────────────────
export type PerformanceSortKey = 'lastReply' | 'created' | 'replies' | 'engagement';
export const PERFORMANCE_SORT_OPTIONS: readonly (ListControlOption & { value: PerformanceSortKey })[] = [
    { value: 'lastReply', label: 'Recent activity' },
    { value: 'created', label: 'Newest' },
    { value: 'replies', label: 'Most replies' },
    { value: 'engagement', label: 'Highest engagement' },
];

// ── Replies (view filter) ────────────────────────────────────────────────────
// Named `ReplyFeedView` (not `ReplyView`) to avoid colliding with the reply
// *entity* view type `ReplyView` from `shared/types/views`.
export type ReplyFeedView = 'unread' | 'live' | 'archived' | 'all';
export const REPLY_VIEW_OPTIONS: readonly (ListControlOption & { value: ReplyFeedView })[] = [
    { value: 'unread', label: 'Unread' },
    { value: 'live', label: 'Live' },
    { value: 'archived', label: 'Archived' },
    { value: 'all', label: 'All' },
];

// ── Replies (sort) ───────────────────────────────────────────────────────────
// No sort options: the Replies feed can only be served newest-first today, so
// there is nothing to choose between. See docs/tech-debt.md #9 — when Antiphony's
// `GET /posts` learns an `order` param, add the newest/oldest pair back here
// (typed `value: ReplyFeedOrder` from `reply-feed-key`).
