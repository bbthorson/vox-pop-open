'use client';

import React, { useCallback } from 'react';
import { Search, X } from 'lucide-react';
import { Button } from '@vox-pop/ui/components/ui/button';
import { PanelSearchInput } from './PanelSearchInput';

export interface PanelSearchProps {
    /** Whether the field is showing. Owned by the panel — see the note below. */
    open: boolean;
    onOpenChange: (open: boolean) => void;
    value: string;
    onChange: (value: string) => void;
    /**
     * Names the scope being searched — "Search Inbox", "Search Prompts". Used
     * as the placeholder *and* as the collapsed button's accessible name, so
     * the affordance says what it will search before it is opened. The old
     * always-expanded field read "Search replies…" on a panel titled Inbox.
     */
    label: string;
}

/**
 * The dashboard's search affordance: a magnifier that expands into a field
 * filling the panel header.
 *
 * **Why the open state lives in the panel, not here.** Opening search hides the
 * panel title and the filter picker, which are siblings passed to
 * {@link PanelHeader} by the panel. An overlay drawn from inside this component
 * could cover them visually, but they would stay in the accessibility tree and
 * in the tab order — a screen reader would still announce a title the sighted
 * user cannot see, and Tab would land on an invisible select. Lifting the flag
 * one level lets the panel simply not render them, so what is gone is gone in
 * every representation. That is also why this is not a `search` prop on
 * `PanelHeader` any more: the header is a three-slot layout that knows nothing
 * about search, and this composes into its leading slot like the back button
 * composes into the detail panels'.
 *
 * Dismissing clears the query. The alternative — keeping it — leaves a filtered
 * list with no visible cause, which is the bug the collapsed magnifier would
 * otherwise introduce.
 */
export function PanelSearch({ open, onOpenChange, value, onChange, label }: PanelSearchProps) {
    const close = useCallback(() => {
        onChange('');
        onOpenChange(false);
    }, [onChange, onOpenChange]);

    if (!open) {
        return (
            <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8 -ml-2 text-muted-foreground shrink-0"
                onClick={() => onOpenChange(true)}
                aria-label={label}
                title={label}
                data-testid="panel-search-open"
            >
                <Search className="h-4 w-4" />
            </Button>
        );
    }

    return (
        <>
            <PanelSearchInput
                className="flex-1 min-w-0"
                value={value}
                onChange={onChange}
                placeholder={label}
                ariaLabel={label}
                autoFocus
                onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                        // Stop the panel's own key handling (and any Radix
                        // dismissable layer above) from also acting on it.
                        e.preventDefault();
                        e.stopPropagation();
                        close();
                    }
                }}
            />
            <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8 text-muted-foreground shrink-0"
                onClick={close}
                aria-label="Close search"
                title="Close search"
                data-testid="panel-search-close"
            >
                <X className="h-4 w-4" />
            </Button>
        </>
    );
}
