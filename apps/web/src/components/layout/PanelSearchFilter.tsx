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

export interface FilterOption {
    value: string;
    label: string;
}

interface PanelSearchFilterProps {
    searchValue: string;
    onSearchChange: (value: string) => void;
    searchPlaceholder?: string;
    searchAriaLabel?: string;
    /** Unique id wiring the visible label to the select trigger for a11y. */
    filterId: string;
    filterLabel: string;
    filterValue: string;
    onFilterChange: (value: string) => void;
    filterOptions: FilterOption[];
    filterAriaLabel?: string;
}

/**
 * Shared search-input + filter-select bar used in every dashboard list panel.
 * Renders inside a PanelControls wrapper so callers don't need to add one.
 * All filtering/sorting logic stays in the parent — this component only fires
 * callbacks and renders the provided options.
 */
export function PanelSearchFilter({
    searchValue,
    onSearchChange,
    searchPlaceholder = 'Search…',
    searchAriaLabel,
    filterId,
    filterLabel,
    filterValue,
    onFilterChange,
    filterOptions,
    filterAriaLabel,
}: PanelSearchFilterProps) {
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
            <div className="flex items-center gap-1.5 shrink-0">
                <label htmlFor={filterId} className="text-xs text-muted-foreground select-none">
                    {filterLabel}
                </label>
                <Select value={filterValue} onValueChange={onFilterChange}>
                    <SelectTrigger id={filterId} className="h-8 w-40" aria-label={filterAriaLabel ?? filterLabel}>
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        {filterOptions.map((opt) => (
                            <SelectItem key={opt.value} value={opt.value}>
                                {opt.label}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
            </div>
        </PanelControls>
    );
}
