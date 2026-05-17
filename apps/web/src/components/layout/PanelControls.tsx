import React from 'react';
import { cn } from '@/lib/utils';

// TODO(search-filter-rework): Panel-level search inputs are stubbed today
// (no wiring). Replies has no search at all; People had appbar-driven
// filtering that was removed when we unified the headers. Revisit as a
// single pass across all three panels — likely co-designed with whatever
// filter/sort model we land on.

interface PanelControlsProps {
    children?: React.ReactNode;
    className?: string;
}

/**
 * Controls row that sits directly under a {@link PanelHeader}. Houses
 * the (stubbed) search input on the left and any panel-specific sort
 * or filter trigger on the right. Spacing/border match the panel header
 * for a uniform top-of-panel block across the dashboard tabs.
 */
export function PanelControls({ children, className }: PanelControlsProps) {
    return (
        <div
            className={cn(
                'px-4 py-2 border-b border-border/50 flex items-center gap-2',
                className
            )}
        >
            {children}
        </div>
    );
}
