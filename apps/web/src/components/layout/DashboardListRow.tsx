'use client';

import React from 'react';
import { cn } from '@/lib/utils';

interface DashboardListRowProps {
    /** Selected state — applies primary left-rail border and accent background. */
    isSelected?: boolean;
    /** Click handler for the row. */
    onSelect?: () => void;
    /** Left content slot (avatar, icon, checkbox). Optional. */
    leftSlot?: React.ReactNode;
    /** Primary title (heading line). */
    title?: React.ReactNode;
    /** Inline pills next to the title (unread dot, status badges). */
    titleBadges?: React.ReactNode;
    /** Secondary line beneath the title. */
    metaLine?: React.ReactNode;
    /** Optional extra row beneath meta (transcription, sentiment bar). */
    extraRow?: React.ReactNode;
    /** Right content slot (chevron, menu, action buttons). */
    rightSlot?: React.ReactNode;
    /**
     * Row emphasis variant.
     * - `default` — normal row
     * - `subtle` — dims the row (archived / inactive). Replaces `opacity-60`.
     * - `unread` — soft muted background to mark unread/new items.
     *   Centralized here so panels don't duplicate the styling via `className`.
     */
    emphasis?: 'default' | 'subtle' | 'unread';
    testId?: string;
    className?: string;
    /** Escape hatch for compositions that need custom content inside the row. */
    children?: React.ReactNode;
}

/**
 * Canonical list row for the dashboard list panels. Centralizes padding,
 * border treatment, hover, and selected states so every panel's rows
 * look like siblings — even when their slot contents diverge (avatars vs
 * no avatar, chevrons vs action menus, etc.).
 *
 * Selection always reserves a 2px left rail (`border-l-2 border-l-transparent`
 * baseline → `border-l-primary` selected) so the row doesn't shift when its
 * state flips.
 */
export function DashboardListRow({
    isSelected = false,
    onSelect,
    leftSlot,
    title,
    titleBadges,
    metaLine,
    extraRow,
    rightSlot,
    emphasis = 'default',
    testId,
    className,
    children,
}: DashboardListRowProps) {
    // Uses `<div role="button">` rather than `<button>` so internal interactive
    // elements (Links, action menus, play buttons) nest cleanly. We get
    // keyboard activation via Enter/Space and focus via tabIndex.
    const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (!onSelect) return;
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onSelect();
        }
    };

    return (
        <div
            role={onSelect ? 'button' : undefined}
            tabIndex={onSelect ? 0 : undefined}
            onClick={onSelect}
            onKeyDown={onSelect ? handleKeyDown : undefined}
            data-testid={testId}
            className={cn(
                'relative w-full text-left group transition-colors px-4 py-3 border-b border-border/50 flex items-center gap-3',
                'border-l-2 border-l-transparent',
                onSelect && 'cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
                isSelected
                    ? 'bg-accent border-l-primary'
                    : [
                        emphasis === 'unread' && 'bg-muted/50',
                        onSelect && 'hover:bg-accent/50',
                    ],
                emphasis === 'subtle' && 'opacity-60',
                className,
            )}
        >
            {leftSlot != null && (
                <div className="flex-shrink-0">{leftSlot}</div>
            )}
            <div className="flex-1 min-w-0">
                {(title != null || titleBadges != null) && (
                    <div className="flex items-center gap-2 min-w-0">
                        {title != null && (
                            <span className="text-sm font-medium text-foreground line-clamp-1 min-w-0">
                                {title}
                            </span>
                        )}
                        {titleBadges}
                    </div>
                )}
                {metaLine != null && (
                    <div className="mt-1 text-xs text-muted-foreground">
                        {metaLine}
                    </div>
                )}
                {extraRow != null && (
                    <div className="mt-1.5">{extraRow}</div>
                )}
                {children}
            </div>
            {rightSlot != null && (
                <div className="flex-shrink-0 flex items-center gap-1">
                    {rightSlot}
                </div>
            )}
        </div>
    );
}
