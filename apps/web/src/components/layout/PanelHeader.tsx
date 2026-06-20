import React from 'react';
import { cn } from '@vox-pop/ui/lib/utils';

interface PanelHeaderProps {
    /** Panel title label. Rendered in Arvo small-caps tracked for workspace density. */
    title?: string;
    /** Optional content to render on the left (e.g. back button) */
    left?: React.ReactNode;
    /** Optional content to render on the right (e.g. count badge or actions) */
    right?: React.ReactNode;
    /** Additional children rendered inside the header */
    children?: React.ReactNode;
    className?: string;
}

/**
 * Consistent panel header bar used across all three-pane layouts.
 * Uniform h-12 height, sticky positioning, dense-pro register.
 *
 * The title uses font-heading (Arvo) at a small tracked size — a subtle
 * nod to the editorial brand on public pages without sacrificing dashboard
 * density. Not intended to be editorial — stays within the workspace token set.
 */
export function PanelHeader({ title, left, right, children, className }: PanelHeaderProps) {
    return (
        <div
            className={cn(
                'h-12 px-4 border-b border-border bg-background/95 backdrop-blur sticky top-0 z-10 flex items-center gap-3 shrink-0',
                className
            )}
        >
            {left}
            {title && (
                <span className="font-heading font-bold text-[0.8125rem] uppercase tracking-[0.08em] text-foreground/85">
                    {title}
                </span>
            )}
            {children}
            {right && (
                <div className="ml-auto flex items-center gap-1 flex-shrink-0">
                    {right}
                </div>
            )}
        </div>
    );
}
