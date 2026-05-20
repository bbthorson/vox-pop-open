import React, { memo } from 'react';
import { formatDistanceToNow } from 'date-fns';
import type { PromptView } from 'shared/types';
import { cn } from '@/lib/utils';

interface PromptListItemProps {
    prompt: PromptView;
    isActive: boolean;
    onSelect: (prompt: PromptView) => void;
}

export const PromptListItem = memo(function PromptListItem({
    prompt,
    isActive,
    onSelect
}: PromptListItemProps) {
    // Defensive date coercion — see ReplyListItem.tsx for the rationale.
    // `new Date(value)` accepts Date | number | string, so no explicit
    // `instanceof Date` branch is needed; the NaN check catches anything
    // that doesn't parse to a valid Date.
    const createdAt = new Date(prompt.record.createdAt);
    const hasValidCreatedAt = !!prompt.record.createdAt && !Number.isNaN(createdAt.getTime());
    return (
        <button
            onClick={() => onSelect(prompt)}
            aria-label={`Select prompt: ${prompt.record.title}`}
            aria-current={isActive ? 'true' : undefined}
            className={cn(
                "w-full text-left px-4 py-3 border rounded-xl md:rounded-none md:border-0 md:border-b border-border transition-all duration-150",
                isActive
                    ? "bg-accent/40 border-l-[3px] border-l-primary md:border-l-[3px] md:border-l-primary"
                    : "hover:bg-accent/20 md:border-l-[3px] md:border-l-transparent hover:md:border-l-primary/30"
            )}
        >
            <div className="flex items-start justify-between mb-1">
                <h3 className="font-medium line-clamp-1 pr-2 text-sm">{prompt.record.title}</h3>
                {/* Reply count from view */}
                {prompt.replyCount > 0 && (
                    <span className="flex-shrink-0 px-1.5 py-0.5 rounded-full bg-secondary text-secondary-foreground text-xs font-medium">
                        {prompt.replyCount}
                    </span>
                )}
            </div>
            <div className="flex items-center gap-3 text-xs text-muted-foreground">
                <span className={cn(
                    "px-1.5 py-0.5 rounded-full text-xs font-medium transition-colors",
                    prompt.record.status === 'live'
                        ? "bg-success/10 text-success"
                        : "bg-muted text-muted-foreground"
                )}>
                    {prompt.record.status === 'live' ? 'Active' : 'Archived'}
                </span>
                {hasValidCreatedAt && (
                    <>
                        <span className="md:hidden">•</span>
                        <span className="md:hidden">
                            {formatDistanceToNow(createdAt, { addSuffix: true })}
                        </span>
                    </>
                )}
            </div>
        </button>
    );
});
