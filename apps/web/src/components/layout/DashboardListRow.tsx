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
    // Uses `<div role="button">` rather than `<button>` so internal interactive
    // elements (Links, action menus, play buttons) nest cleanly. We get
    // keyboard activation via Enter/Space and focus via tabIndex.
    //
    // ArrowUp/ArrowDown move focus to the previous/next sibling row, so a
    // keyboard user can scan the list without tabbing through every
    // interactive child element. Uses sibling traversal (vs a roving-tabIndex
    // approach) so the primitive stays stateless — siblings don't need to
    // coordinate. Looks up the next focusable row by `role="button"` on the
    // parent's children to skip non-row siblings (filter-chip rows, headers).
    const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (!onSelect) return;
        if (e.key === 'Enter' || e.key === ' ') {
            // Only when the row itself has focus. Enter/Space on a control
            // inside it (Play, Share, the menu trigger, a link) bubbles up here
            // — React events even bubble out of portals, so a dialog opened
            // from the row lands here too — and handling it cancelled the
            // control's own action and opened the row instead.
            if (e.target !== e.currentTarget) return;
            e.preventDefault();
            onSelect();
            return;
        }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            // Walk up to find the nearest ancestor with multiple sibling rows.
            // Some callers (e.g. ReplyListItem) wrap each row in an animation
            // `<div>`, so the immediate parent may only contain the single
            // row. The `[role="button"]` selector only matches DashboardListRow
            // wrappers — native `<button>` children inside rows (play, menu,
            // etc.) don't carry the attribute, so they're safely excluded.
            let container: HTMLElement | null = e.currentTarget.parentElement;
            let rows: HTMLElement[] = [];
            while (container) {
                rows = Array.from(container.querySelectorAll<HTMLElement>('[role="button"]'));
                if (rows.length > 1) break;
                container = container.parentElement;
            }
            if (rows.length <= 1) return;
            const idx = rows.indexOf(e.currentTarget);
            if (idx === -1) return;
            const nextIdx = e.key === 'ArrowDown' ? idx + 1 : idx - 1;
            const next = rows[nextIdx];
            if (next) {
                e.preventDefault();
                next.focus();
            }
        }
    };

    return (
        <div
            role={onSelect ? 'button' : undefined}
            tabIndex={onSelect ? 0 : undefined}
            // Selection is conveyed visually by the `border-l-primary` rail and
            // the accent tint below; without this it reached assistive tech not
            // at all, so a screen-reader user could not tell which row the
            // detail pane was showing.
            //
            // `aria-current` rather than `aria-pressed`: these rows are not
            // toggles, they mark the one item in the list whose detail is open,
            // which is what `aria-current` is defined for. It also only appears
            // on the selected row, where `aria-pressed` would make every other
            // row in a long list announce "not pressed".
            aria-current={onSelect && isSelected ? true : undefined}
            onClick={onSelect}
            onKeyDown={onSelect ? handleKeyDown : undefined}
            data-testid={testId}
            className={cn(
                'relative w-full text-left group transition-colors px-4 py-3 border-b border-border/50 flex items-center gap-3',
                'border-l-2 border-l-transparent',
                onSelect && 'cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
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
