import type { ListControlOption } from '@/components/layout/ListControls';
import type { ReplyFeedOrder } from '@/hooks/reply-feed-key';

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
// The Replies feed is server-sorted + cursor-paginated, so unlike People /
// Performance (client-side sort) this drives the `order` query param on
// `/api/v1/replies/feed`. `value` is `ReplyFeedOrder` from `reply-feed-key`.
export const REPLY_SORT_OPTIONS: readonly (ListControlOption & { value: ReplyFeedOrder })[] = [
    { value: 'newest', label: 'Newest' },
    { value: 'oldest', label: 'Oldest' },
];
