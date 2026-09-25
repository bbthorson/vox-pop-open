import React from 'react';
import { Skeleton } from '@vox-pop/ui/components/ui/skeleton';
import { PanelHeader } from './PanelHeader';

/**
 * The placeholder panes every dashboard loading state draws.
 *
 * ── Why this is shared, and why it renders the real `PanelHeader` ────────────
 * July audit C1 and C11 were the same bug in two places: `(dashboard)/loading.tsx`
 * and People's own skeleton each hand-drew a panel, and each drifted from the
 * panel it stood in for. Between them they got the header height wrong (`h-16`
 * against `PanelHeader`'s `h-12`), the row padding wrong (`px-3` against
 * `DashboardListRow`'s `px-4`), the list width wrong (a fixed `300px` against
 * `WorkspaceLayout`'s `400/460/500`), and both drew a `h-9 w-9` avatar per row
 * that no list row in this app has ever rendered — neither `ReplyListItem` nor
 * `PersonListItem` passes a `leftSlot`. So the list visibly jumped down, left
 * and sideways the moment data arrived. That is June's **D1**, which was closed
 * for the two-pane geometry and left open for the internals.
 *
 * Copying the numbers over would fix today's mismatch and drift again the next
 * time a panel changes, so the geometry is *derived* instead: the header here
 * IS `PanelHeader`, and callers get the list width by rendering these inside
 * `WorkspaceLayout` rather than sizing a column themselves. What remains
 * hand-written is only what a skeleton must invent — how many rows, and how
 * wide each bar is.
 *
 * ── Why the rows are row-shaped ──────────────────────────────────────────────
 * Both this route-level skeleton and `ReplyFeedPanel`'s own loading state draw
 * `ListRowSkeleton`, so whichever replaces the other, nothing moves. They used
 * to be rounded `h-16` blocks in a padded column, which matched each other but
 * not the rows that followed, so the list still jumped once when data landed.
 * `ListRowSkeleton` borrows `DashboardListRow`'s box (padding, hairline, left
 * rail) rather than its internals, which is all a placeholder has to match.
 */

/** Rows to draw. Eight overfills a short viewport and underfills nothing. */
const PLACEHOLDER_ROWS = [0, 1, 2, 3, 4, 5, 6, 7];

interface ListPaneSkeletonProps {
    /**
     * Drawn in the header's title position. Omit while the panel's own title is
     * genuinely unknown; pass one when the route already knows it ("People"),
     * so the header doesn't swap text after paint.
     */
    title?: string;
}

export function ListPaneSkeleton({ title }: ListPaneSkeletonProps) {
    return (
        <div className="h-full flex flex-col bg-background">
            {title ? (
                <PanelHeader title={title} />
            ) : (
                <PanelHeader>
                    <Skeleton className="h-4 w-24" />
                </PanelHeader>
            )}
            <div className="flex-1 overflow-y-auto" aria-hidden="true">
                {PLACEHOLDER_ROWS.map((i) => (
                    <ListRowSkeleton key={i} />
                ))}
            </div>
        </div>
    );
}

/**
 * One placeholder list row, in `DashboardListRow`'s box: `px-4 py-3`, the
 * `border-b border-border/50` hairline and the reserved 2px left rail, with a
 * title bar and a meta bar. Keep the box classes in step with that component.
 */
export function ListRowSkeleton() {
    return (
        <div className="border-b border-border/50 border-l-2 border-l-transparent px-4 py-3" data-testid="list-row-skeleton">
            <Skeleton className="h-4 w-3/5" />
            <Skeleton className="mt-2 h-3 w-2/5" />
        </div>
    );
}

/**
 * The detail side. Deliberately vaguer than the list: the three detail panels
 * diverge far more than the list rows do, so a precise shape would be wrong for
 * two of them whichever one it was modelled on.
 */
export function DetailPaneSkeleton() {
    return (
        <div className="h-full flex flex-col bg-background" aria-hidden="true">
            <PanelHeader>
                <Skeleton className="h-4 w-32" />
            </PanelHeader>
            <div className="p-6 space-y-6">
                <div className="space-y-3">
                    <div className="flex items-center gap-3">
                        <Skeleton className="h-12 w-12 rounded-full" />
                        <div className="space-y-2 flex-1">
                            <Skeleton className="h-5 w-1/4" />
                            <Skeleton className="h-4 w-1/3" />
                        </div>
                    </div>
                    <Skeleton className="h-24 w-full rounded-xl" />
                </div>
                <div className="space-y-4">
                    <Skeleton className="h-10 w-full" />
                    <Skeleton className="h-48 w-full rounded-xl" />
                </div>
            </div>
        </div>
    );
}
