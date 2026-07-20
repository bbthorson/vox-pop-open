'use client';

import React from 'react';
import { Search } from 'lucide-react';
import { Input } from '@vox-pop/ui/components/ui/input';
import { cn } from '@vox-pop/ui/lib/utils';

/**
 * The search affordance shared by every dashboard tab. Wired by the parent
 * panel and placed in the {@link PanelHeader} title row (not the controls row),
 * so search lives in the same spot on Prompts, Replies, and Relationships.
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
}: PanelSearchControl & { className?: string }) {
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
                className="pl-7 h-8"
                aria-label={label}
            />
        </div>
    );
}
