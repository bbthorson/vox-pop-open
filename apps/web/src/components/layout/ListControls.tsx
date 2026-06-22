'use client';

import React from 'react';
import { Search } from 'lucide-react';
import { Input } from '@vox-pop/ui/components/ui/input';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@vox-pop/ui/components/ui/select';
import { PanelControls } from './PanelControls';

export interface ListControlOption {
    value: string;
    label: string;
}

/** A labeled <select> slot — used for both the sort and filter controls. */
export interface ListSelectControl {
    /** Unique id wiring the visible label to the select trigger for a11y. */
    id: string;
    label: string;
    value: string;
    onChange: (value: string) => void;
    options: readonly ListControlOption[];
    ariaLabel?: string;
}

interface ListControlsProps {
    searchValue: string;
    onSearchChange: (value: string) => void;
    searchPlaceholder?: string;
    searchAriaLabel?: string;
    /** Optional filter slot ("what's shown" — e.g. the replies view). */
    filter?: ListSelectControl;
    /** Optional sort slot ("how it's ordered"). */
    sort?: ListSelectControl;
}

/**
 * Shared list-controls bar for every dashboard tab: a search input plus an
 * optional **filter** select and an optional **sort** select. Each tab supplies
 * whichever slots apply via the per-tab descriptors in
 * `config/dashboard-controls.ts`, so the controls look and behave the same
 * everywhere — the inconsistency where one tab's single dropdown meant "sort"
 * and another's meant "filter" is gone.
 *
 * All sort/filter *logic* stays in the parent panel — this component only fires
 * callbacks and renders the provided options. Replaces the older
 * `PanelSearchFilter` (single generic select).
 */
export function ListControls({
    searchValue,
    onSearchChange,
    searchPlaceholder = 'Search…',
    searchAriaLabel,
    filter,
    sort,
}: ListControlsProps) {
    return (
        <PanelControls>
            <div className="relative flex-1">
                <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
                <Input
                    placeholder={searchPlaceholder}
                    value={searchValue}
                    onChange={(e) => onSearchChange(e.target.value)}
                    className="pl-7 h-8"
                    aria-label={searchAriaLabel ?? searchPlaceholder}
                />
            </div>
            {/* Filter ("what") before Sort ("how"), both right-aligned. */}
            {filter && <LabeledSelect control={filter} />}
            {sort && <LabeledSelect control={sort} />}
        </PanelControls>
    );
}

function LabeledSelect({ control }: { control: ListSelectControl }) {
    return (
        <div className="flex items-center gap-1.5 shrink-0">
            <label htmlFor={control.id} className="text-xs text-muted-foreground select-none">
                {control.label}
            </label>
            <Select value={control.value} onValueChange={control.onChange}>
                {/* No default aria-label: the visible <label htmlFor> already
                    names the trigger, so duplicating it would double-announce.
                    Only honour an explicit override. */}
                <SelectTrigger id={control.id} className="h-8 w-40" aria-label={control.ariaLabel}>
                    <SelectValue />
                </SelectTrigger>
                <SelectContent>
                    {control.options.map((opt) => (
                        <SelectItem key={opt.value} value={opt.value}>
                            {opt.label}
                        </SelectItem>
                    ))}
                </SelectContent>
            </Select>
        </div>
    );
}
