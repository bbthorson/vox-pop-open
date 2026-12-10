'use client';

import React from 'react';
import { Archive, MailOpen, MoreVertical, RotateCcw } from 'lucide-react';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from '@vox-pop/ui/components/ui/dropdown-menu';

type ReplyStatus = 'live' | 'archived';

interface ReplyListItemMenuProps {
    isArchived: boolean;
    isRead: boolean;
    onStatusChange: (status: ReplyStatus) => void;
    /** Omitted when the surface has no mark-unread wiring; the item hides. */
    onMarkUnread?: () => void;
}

/**
 * Per-row action menu for a reply (Mark unread / Archive / Restore).
 *
 * **No Delete.** There used to be one, and it could never work: the BFF's
 * `PATCH /replies/:id/status` accepts `live | archived` only, so `'deleted'`
 * was rejected at the schema with a 400 (pinned by a test in
 * `apps/vox-pop-api/…/replies.test.ts`). The visible result was a row that
 * vanished optimistically, reappeared on rollback, and left a generic
 * "Failed to update reply status" behind. Archive is the real triage action —
 * it hides the reply from the default inbox and is reversible. Actually
 * destroying the audio means deleting the Antiphony post, which is a platform
 * concern in the `bbthorson/antiphony` repo; see `docs/tech-debt.md`.
 *
 * **Visible on touch.** The trigger used to be a flat
 * `opacity-0 group-hover:opacity-100`, which on a touch device — where no
 * hover event ever fires — left Archive and Delete permanently invisible but
 * still hittable: the worst half of both worlds. Hover-to-reveal is now scoped
 * to pointers that actually hover, so coarse-pointer devices get a persistently
 * visible trigger and the desktop row stays uncluttered.
 *
 * **Radix, not hand-rolled.** The previous implementation was a bespoke `div`
 * dropdown that closed on `mousedown` only: no Escape, no arrow-key navigation,
 * no focus return to the trigger, and no `aria-haspopup` / `aria-expanded`.
 * `DropdownMenu` provides all of that, and — because its content is portaled at
 * `z-50` — it also removes the reason the open state used to be lifted into
 * `ReplyListItem` (that existed solely so the row could take `z-30` and paint
 * its dropdown above sibling rows).
 */
export function ReplyListItemMenu({
    isArchived,
    isRead,
    onStatusChange,
    onMarkUnread,
}: ReplyListItemMenuProps) {
    return (
        // The row is a `role="button"` with its own onClick, and React
        // propagates events through portals via the React tree — so without
        // this, opening the menu or picking an item would also select the row.
        <div onClick={(e) => e.stopPropagation()}>
            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <button
                        type="button"
                        className={[
                            'p-1.5 rounded-full text-muted-foreground transition-opacity cursor-pointer',
                            'hover:bg-accent/10 hover:text-foreground',
                            'focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden',
                            // Visible by default — this is what touch gets.
                            'opacity-100',
                            // Only devices with a real hover pointer get the
                            // reveal-on-hover treatment.
                            '[@media(hover:hover)]:opacity-0',
                            '[@media(hover:hover)]:group-hover:opacity-100',
                            // Keep it on screen while focused or while its own
                            // menu is open, on every device.
                            'focus-visible:opacity-100 data-[state=open]:opacity-100',
                        ].join(' ')}
                        aria-label="Reply actions"
                    >
                        <MoreVertical className="h-4 w-4" />
                    </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-[140px]">
                    {/* Only offered on a read reply — there is nothing to undo
                        on an unread one, and opening a reply marks it read, so
                        this is the escape hatch from that automatic write. */}
                    {isRead && onMarkUnread && (
                        <DropdownMenuItem onSelect={onMarkUnread}>
                            <MailOpen className="h-3.5 w-3.5 mr-2" />
                            Mark unread
                        </DropdownMenuItem>
                    )}
                    {isArchived ? (
                        <DropdownMenuItem onSelect={() => onStatusChange('live')}>
                            <RotateCcw className="h-3.5 w-3.5 mr-2" />
                            Restore
                        </DropdownMenuItem>
                    ) : (
                        <DropdownMenuItem onSelect={() => onStatusChange('archived')}>
                            <Archive className="h-3.5 w-3.5 mr-2" />
                            Archive
                        </DropdownMenuItem>
                    )}
                </DropdownMenuContent>
            </DropdownMenu>
        </div>
    );
}
