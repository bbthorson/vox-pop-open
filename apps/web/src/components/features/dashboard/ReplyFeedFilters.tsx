'use client';

import React from 'react';
import {
    Sheet,
    SheetContent,
    SheetHeader,
    SheetTitle,
    SheetDescription,
    SheetFooter,
} from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';
import { Segment } from '@/components/ui/Segment';
import { cn } from '@/lib/utils';
import type { PromptView } from 'shared/types';
import type {
    ReplyFeedFilters as Filters,
    FeedStatusFilter,
    FeedReadFilter,
} from '@/hooks/use-reply-feed';

interface ReplyFeedFiltersProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    filters: Filters;
    onChange: (next: Filters) => void;
    allPrompts: PromptView[];
}

const STATUS_OPTIONS: { value: FeedStatusFilter; label: string }[] = [
    { value: 'live', label: 'Live' },
    { value: 'archived', label: 'Archived' },
    { value: 'all', label: 'All' },
];

const READ_OPTIONS: { value: FeedReadFilter; label: string }[] = [
    { value: 'all', label: 'All' },
    { value: 'unread', label: 'Unread' },
    { value: 'read', label: 'Read' },
];


export function ReplyFeedFilters({
    open,
    onOpenChange,
    filters,
    onChange,
    allPrompts,
}: ReplyFeedFiltersProps) {
    const reset = () =>
        onChange({ promptId: null, status: 'live', readStatus: 'all' });

    return (
        <Sheet open={open} onOpenChange={onOpenChange}>
            <SheetContent side="right" className="w-full sm:max-w-md overflow-y-auto">
                <SheetHeader>
                    <SheetTitle>Filter replies</SheetTitle>
                    <SheetDescription>
                        Scope the feed by prompt, status, or read state.
                    </SheetDescription>
                </SheetHeader>

                <div className="mt-6 space-y-6">
                    <section>
                        <label className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                            Status
                        </label>
                        <div className="mt-2">
                            <Segment
                                options={STATUS_OPTIONS}
                                value={filters.status}
                                onChange={(v) => onChange({ ...filters, status: v })}
                            />
                        </div>
                    </section>

                    <section>
                        <label className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                            Read state
                        </label>
                        <div className="mt-2">
                            <Segment
                                options={READ_OPTIONS}
                                value={filters.readStatus}
                                onChange={(v) => onChange({ ...filters, readStatus: v })}
                            />
                        </div>
                    </section>

                    <section>
                        <label className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                            Prompt
                        </label>
                        <div className="mt-2 space-y-1 max-h-[40vh] overflow-y-auto pr-1">
                            <button
                                type="button"
                                onClick={() => onChange({ ...filters, promptId: null })}
                                className={cn(
                                    'w-full text-left px-3 py-2 rounded-md text-sm transition-colors cursor-pointer',
                                    !filters.promptId
                                        ? 'bg-primary/10 text-primary font-medium'
                                        : 'hover:bg-accent text-foreground/80'
                                )}
                            >
                                All prompts
                            </button>
                            {allPrompts.map((p) => (
                                <button
                                    key={p.record.id}
                                    type="button"
                                    onClick={() =>
                                        onChange({ ...filters, promptId: p.record.id })
                                    }
                                    className={cn(
                                        'w-full text-left px-3 py-2 rounded-md text-sm transition-colors cursor-pointer truncate',
                                        filters.promptId === p.record.id
                                            ? 'bg-primary/10 text-primary font-medium'
                                            : 'hover:bg-accent text-foreground/80'
                                    )}
                                    title={p.record.title}
                                >
                                    {p.record.title}
                                </button>
                            ))}
                            {allPrompts.length === 0 && (
                                <p className="px-3 py-2 text-xs text-muted-foreground">
                                    No prompts yet.
                                </p>
                            )}
                        </div>
                    </section>
                </div>

                <SheetFooter className="mt-6 flex-row justify-between gap-2 sm:justify-between">
                    <Button variant="ghost" onClick={reset}>
                        Reset
                    </Button>
                    <Button onClick={() => onOpenChange(false)}>Done</Button>
                </SheetFooter>
            </SheetContent>
        </Sheet>
    );
}
