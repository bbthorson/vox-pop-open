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
    /**
     * Render the field inert. For a panel whose search backend cannot return
     * results yet — an empty result set is indistinguishable from "you have
     * nothing matching that", so a disabled field that says why beats a live
     * one that always answers "No matches".
     */
    disabled?: boolean;
    /**
     * Why the field is disabled. Replaces the placeholder and is exposed as the
     * accessible name + hover title, so the reason reaches sighted, screen-reader,
     * and hover users alike. Ignored unless `disabled`.
     */
    disabledReason?: string;
}

export function PanelSearchInput({
    value,
    onChange,
    placeholder = 'Search…',
    ariaLabel,
    disabled,
    disabledReason,
    className,
}: PanelSearchControl & { className?: string }) {
    // A disabled field's reason IS its label — a user who can't type needs the
    // explanation in the spot the placeholder would have been.
    const shownPlaceholder = disabled && disabledReason ? disabledReason : placeholder;
    const label = disabled && disabledReason ? disabledReason : (ariaLabel ?? placeholder);

    return (
        <div className={cn('relative', className)}>
            <Search
                className={cn(
                    'absolute left-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 pointer-events-none',
                    disabled ? 'text-muted-foreground/50' : 'text-muted-foreground'
                )}
            />
            <Input
                placeholder={shownPlaceholder}
                // Default to '' so a parent passing undefined/null during a
                // loading state can't flip this from uncontrolled to controlled.
                value={value ?? ''}
                onChange={(e) => onChange(e.target.value)}
                disabled={disabled}
                title={disabled ? disabledReason : undefined}
                className="pl-7 h-8"
                aria-label={label}
            />
        </div>
    );
}
