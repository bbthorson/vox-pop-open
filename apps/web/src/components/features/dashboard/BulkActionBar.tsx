'use client';

import { memo } from 'react';
import { Archive, Trash2, Eye, X } from 'lucide-react';
import { Button } from '@vox-pop/ui/components/ui/button';

interface BulkActionBarProps {
    selectedCount: number;
    totalCount: number;
    onSelectAll: () => void;
    onDeselectAll: () => void;
    onMarkRead: () => void;
    onArchive: () => void;
    onDelete: () => void;
    onExit: () => void;
    isPending: boolean;
}

export const BulkActionBar = memo(function BulkActionBar({
    selectedCount,
    totalCount,
    onSelectAll,
    onDeselectAll,
    onMarkRead,
    onArchive,
    onDelete,
    onExit,
    isPending,
}: BulkActionBarProps) {
    const allSelected = selectedCount === totalCount && totalCount > 0;

    return (
        <div className="sticky top-0 z-30 bg-accent border-b border-border px-4 py-2 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
                <button
                    type="button"
                    onClick={onExit}
                    className="p-1 rounded hover:bg-background/50 text-muted-foreground cursor-pointer"
                    aria-label="Exit multi-select"
                >
                    <X className="h-4 w-4" />
                </button>
                <span className="text-sm font-medium">
                    {selectedCount} selected
                </span>
                <button
                    type="button"
                    onClick={allSelected ? onDeselectAll : onSelectAll}
                    className="text-xs text-primary hover:underline cursor-pointer"
                >
                    {allSelected ? 'Deselect all' : 'Select all'}
                </button>
            </div>
            <div className="flex items-center gap-1">
                <Button
                    variant="ghost"
                    size="sm"
                    onClick={onMarkRead}
                    disabled={selectedCount === 0 || isPending}
                    className="gap-1 text-xs"
                >
                    <Eye className="h-3.5 w-3.5" />
                    Read
                </Button>
                <Button
                    variant="ghost"
                    size="sm"
                    onClick={onArchive}
                    disabled={selectedCount === 0 || isPending}
                    className="gap-1 text-xs"
                >
                    <Archive className="h-3.5 w-3.5" />
                    Archive
                </Button>
                <Button
                    variant="ghost"
                    size="sm"
                    onClick={onDelete}
                    disabled={selectedCount === 0 || isPending}
                    className="gap-1 text-xs text-destructive hover:text-destructive"
                >
                    <Trash2 className="h-3.5 w-3.5" />
                    Delete
                </Button>
            </div>
        </div>
    );
});
