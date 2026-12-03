'use client';

import React from 'react';
import { cn } from '@vox-pop/ui/lib/utils';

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
    // Uses a stretched native `<button>` inside a non-interactive row container
    // rather than `<div role="button">` wrapping the whole row: ARIA's
    // `role="button"` marks children presentational and fails `nested-interactive`
    // when `leftSlot`/`rightSlot` hold Play or Action Menu buttons.
    //
    // ArrowUp/ArrowDown move focus to the previous/next sibling row trigger,
    // walking up past animation wrappers (e.g. ReplyListItem) via
    // `[data-dashboard-row-trigger]`.
    const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
        if (!onSelect) return;
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            let container: HTMLElement | null = e.currentTarget.closest('[data-dashboard-row]')?.parentElement ?? null;
            let triggers: HTMLElement[] = [];
            while (container) {
                triggers = Array.from(container.querySelectorAll<HTMLElement>('[data-dashboard-row-trigger]'));
                if (triggers.length > 1) break;
                container = container.parentElement;
            }
            if (triggers.length <= 1) return;
            const idx = triggers.indexOf(e.currentTarget);
            if (idx === -1) return;
            const nextIdx = e.key === 'ArrowDown' ? idx + 1 : idx - 1;
            const next = triggers[nextIdx];
            if (next) {
                e.preventDefault();
                next.focus();
            }
        }
    };

    const rowTriggerClass =
        'text-left focus:outline-none after:absolute after:inset-0 after:content-[""] focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring';

    return (
        <div
            data-dashboard-row={onSelect ? '' : undefined}
            data-testid={testId}
            onClick={
                onSelect
                    ? (e) => {
                          const target = e.target as HTMLElement | null;
                          if (target?.closest('button, a, input, select, textarea, [role="menuitem"]')) return;
                          onSelect();
                      }
                    : undefined
            }
            className={cn(
                'relative w-full text-left group transition-colors px-4 py-3 border-b border-border/50 flex items-center gap-3',
                'border-l-2 border-l-transparent',
                onSelect && 'cursor-pointer',
                // Selection and hover are *tints* of --accent, not the raw
                // token. `--accent` is the brand warm gold (32 70% 62%), not
                // the muted highlight shadcn's `bg-accent` normally means, so a
                // solid fill puts `text-muted-foreground` metadata at 2.81:1
                // (light) / 1.40:1 (dark). The tints keep it above AA:
                //   accent/10 (hover)    5.73 light · 6.10 dark
                //   accent/15 (selected) 5.52 light · 5.66 dark
                // Measured on --surface-raised; specs/design-system.md §7 has
                // the full table.
                //
                // Selection stays legible because the 2px `border-l-primary`
                // rail — not the fill — is what actually signals it.
                isSelected
                    ? 'bg-accent/15 border-l-primary'
                    : [
                        emphasis === 'unread' && 'bg-muted/50',
                        onSelect && 'hover:bg-accent/10',
                    ],
                emphasis === 'subtle' && 'opacity-60',
                className,
            )}
        >
            {onSelect && title == null && (
                <button
                    type="button"
                    data-dashboard-row-trigger=""
                    aria-label="Select item"
                    aria-current={isSelected ? true : undefined}
                    onClick={onSelect}
                    onKeyDown={handleKeyDown}
                    className={cn('absolute inset-0', rowTriggerClass)}
                />
            )}
            {leftSlot != null && (
                <div className="relative z-10 flex-shrink-0">{leftSlot}</div>
            )}
            <div className="flex-1 min-w-0">
                {(title != null || titleBadges != null) && (
                    <div className="flex items-center gap-2 min-w-0">
                        {title != null &&
                            (onSelect ? (
                                <button
                                    type="button"
                                    data-dashboard-row-trigger=""
                                    aria-current={isSelected ? true : undefined}
                                    onClick={onSelect}
                                    onKeyDown={handleKeyDown}
                                    className={cn(
                                        'text-sm font-medium text-foreground line-clamp-1 min-w-0',
                                        rowTriggerClass,
                                    )}
                                >
                                    {title}
                                </button>
                            ) : (
                                <span className="text-sm font-medium text-foreground line-clamp-1 min-w-0">
                                    {title}
                                </span>
                            ))}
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
                <div className="relative z-10 flex-shrink-0 flex items-center gap-1">
                    {rightSlot}
                </div>
            )}
        </div>
    );
}
