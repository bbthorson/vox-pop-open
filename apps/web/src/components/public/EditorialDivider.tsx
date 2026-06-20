import React from 'react';
import { cn } from '@vox-pop/ui/lib/utils';

interface EditorialDividerProps {
    /** Optional ornament rendered at the center of the rule — e.g. a small DotPair. */
    ornament?: React.ReactNode;
    className?: string;
}

/**
 * EditorialDivider — hairline rule with an optional centered ornament.
 *
 * Used to separate editorial sections on public pages (creator identity
 * from prompt list, prompt list from footer, etc.). Reads as a
 * magazine-style section break rather than a utilitarian divider.
 */
export function EditorialDivider({ ornament, className }: EditorialDividerProps) {
    if (!ornament) {
        return <hr className={cn('border-0 border-t border-rule/60 w-full', className)} />;
    }

    return (
        <div className={cn('flex items-center w-full gap-4', className)} role="separator">
            <span className="flex-1 h-px bg-rule/60" />
            <span className="shrink-0">{ornament}</span>
            <span className="flex-1 h-px bg-rule/60" />
        </div>
    );
}
