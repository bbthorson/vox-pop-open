'use client';

import React from 'react';
import { Search } from 'lucide-react';
import { Input } from '@vox-pop/ui/components/ui/input';
import { cn } from '@vox-pop/ui/lib/utils';

/**
 * The text field itself. Rendered by {@link PanelSearch} once search has been
 * opened — the collapsed magnifier, the open/close transitions and the Escape
 * handling all live there. Kept as its own component because it is the piece
 * that is purely presentational.
 */
export interface PanelSearchControl {
    value: string;
    onChange: (value: string) => void;
    placeholder?: string;
    ariaLabel?: string;
}

export function PanelSearchInput({
    value,
    onChange,
    placeholder = 'Search…',
    ariaLabel,
    className,
    autoFocus,
    onKeyDown,
}: PanelSearchControl & {
    className?: string;
    /** Focus on mount. {@link PanelSearch} sets this so opening lands the caret. */
    autoFocus?: boolean;
    onKeyDown?: React.KeyboardEventHandler<HTMLInputElement>;
}) {
    const label = ariaLabel ?? placeholder;

    return (
        <div className={cn('relative', className)}>
            <Search
                className="absolute left-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 pointer-events-none text-muted-foreground"
            />
            <Input
                placeholder={placeholder}
                // Default to '' so a parent passing undefined/null during a
                // loading state can't flip this from uncontrolled to controlled.
                value={value ?? ''}
                onChange={(e) => onChange(e.target.value)}
                onKeyDown={onKeyDown}
                // Only ever set by PanelSearch, in response to the user opening
                // search — the caret has to land in the field they just asked
                // for. Never set on a field that appears unprompted.
                autoFocus={autoFocus}
                className="pl-7 h-8"
                aria-label={label}
            />
        </div>
    );
}
