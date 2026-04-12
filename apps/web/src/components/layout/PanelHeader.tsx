import React from 'react';
import { cn } from '@/lib/utils';

interface PanelHeaderProps {
    /** Panel title label */
    title?: string;
    /** Optional content to render on the left (e.g. back button) */
    left?: React.ReactNode;
    /** Optional content to render on the right (e.g. count badge) */
    right?: React.ReactNode;
    /** Additional children rendered inside the header */
    children?: React.ReactNode;
    className?: string;
}

/**
 * Consistent panel header bar used across all three-pane layouts.
 * Provides uniform h-12 height, sticky positioning, and border treatment.
 */
export function PanelHeader({ title, left, right, children, className }: PanelHeaderProps) {
    return (
        <div
            className={cn(
                "h-12 px-4 border-b border-border bg-background/95 backdrop-blur sticky top-0 z-10 flex items-center gap-2 shrink-0",
                className
            )}
        >
            {left}
            {title && <span className="text-sm font-medium">{title}</span>}
            {children}
            {right && <div className="ml-auto flex items-center gap-1 flex-shrink-0">{right}</div>}
        </div>
    );
}
