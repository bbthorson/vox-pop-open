'use client';

import React, { useEffect, useRef } from 'react';
import { Archive, MoreVertical, RotateCcw, Trash2 } from 'lucide-react';

type ReplyStatus = 'live' | 'archived' | 'deleted';

interface ReplyListItemMenuProps {
    isArchived: boolean;
    onStatusChange: (status: ReplyStatus) => void;
    /**
     * Controlled open state. Lifted to the parent so the parent row can apply
     * `z-30` while the dropdown is open (otherwise sibling rows would paint
     * above the dropdown).
     */
    isOpen: boolean;
    onOpenChange: (open: boolean) => void;
}

/**
 * Three-dot action menu for a reply row. Renders the trigger button (hover-
 * revealed via the parent row's `group` class) and the dropdown of actions
 * (Restore/Archive + Delete, depending on the reply's current state).
 *
 * Extracted from `ReplyListItem` so the row composition stays focused on
 * layout + audio interaction; menu interaction lives here.
 */
export function ReplyListItemMenu({
    isArchived,
    onStatusChange,
    isOpen,
    onOpenChange,
}: ReplyListItemMenuProps) {
    const menuRef = useRef<HTMLDivElement>(null);

    // Close menu on outside click. Only listens while open so the global
    // mousedown handler is detached when the menu isn't on screen.
    useEffect(() => {
        if (!isOpen) return;
        const handler = (e: MouseEvent) => {
            if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
                onOpenChange(false);
            }
        };
        document.addEventListener('mousedown', handler);
        return () => document.removeEventListener('mousedown', handler);
    }, [isOpen, onOpenChange]);

    return (
        <div className="relative" ref={menuRef}>
            <button
                type="button"
                onClick={(e) => {
                    e.stopPropagation();
                    onOpenChange(!isOpen);
                }}
                className="p-1.5 rounded-full hover:bg-accent text-muted-foreground hover:text-foreground opacity-0 group-hover:opacity-100 transition-opacity focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none cursor-pointer"
                aria-label="Reply actions"
            >
                <MoreVertical className="h-4 w-4" />
            </button>
            {isOpen && (
                <div className="absolute right-0 top-full mt-1 bg-popover border border-border rounded-md shadow-md z-50 py-1 min-w-[140px]">
                    {isArchived ? (
                        <>
                            <MenuItem
                                icon={RotateCcw}
                                label="Restore"
                                onClick={() => {
                                    onOpenChange(false);
                                    onStatusChange('live');
                                }}
                            />
                            <MenuItem
                                icon={Trash2}
                                label="Delete"
                                tone="destructive"
                                onClick={() => {
                                    onOpenChange(false);
                                    onStatusChange('deleted');
                                }}
                            />
                        </>
                    ) : (
                        <>
                            <MenuItem
                                icon={Archive}
                                label="Archive"
                                onClick={() => {
                                    onOpenChange(false);
                                    onStatusChange('archived');
                                }}
                            />
                            <MenuItem
                                icon={Trash2}
                                label="Delete"
                                tone="destructive"
                                onClick={() => {
                                    onOpenChange(false);
                                    onStatusChange('deleted');
                                }}
                            />
                        </>
                    )}
                </div>
            )}
        </div>
    );
}

interface MenuItemProps {
    icon: React.ComponentType<{ className?: string }>;
    label: string;
    onClick: () => void;
    tone?: 'default' | 'destructive';
}

function MenuItem({ icon: Icon, label, onClick, tone = 'default' }: MenuItemProps) {
    return (
        <button
            type="button"
            className={
                'w-full px-3 py-1.5 text-sm text-left hover:bg-accent flex items-center gap-2 cursor-pointer' +
                (tone === 'destructive' ? ' text-destructive' : '')
            }
            onClick={(e) => {
                e.stopPropagation();
                onClick();
            }}
        >
            <Icon className="h-3.5 w-3.5" />
            {label}
        </button>
    );
}
