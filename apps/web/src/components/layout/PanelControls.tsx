import React from 'react';
import { cn } from '@vox-pop/ui/lib/utils';

interface PanelControlsProps {
    children?: React.ReactNode;
    className?: string;
}

/**
 * Controls row that sits directly under a {@link PanelHeader}. Houses
 * the panel's search input on the left and any panel-specific sort or
 * filter trigger on the right. Spacing/border match the panel header
 * for a uniform top-of-panel block across the dashboard tabs. Each panel
 * supplies its own wired inputs as children (Replies → server-side reply
 * search + View filter; People / Performance → client-side search + sort).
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
