'use client';

import React from 'react';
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
    /** Optional filter slot ("what's shown" — e.g. the replies view). */
    filter?: ListSelectControl;
    /** Optional sort slot ("how it's ordered"). */
    sort?: ListSelectControl;
}

/**
 * Shared filter/sort row for every dashboard tab: an optional **filter** select
 * and an optional **sort** select, right-aligned in the row directly under the
 * {@link PanelHeader}. Search is NOT here — it lives in the header (see
 * {@link PanelSearchInput}) so the affordance is identical across tabs; this
 * row carries only the per-tab selects. Each tab supplies whichever slots apply
 * via the per-tab descriptors in `config/dashboard-controls.ts`, so the same
 * dropdown never means "sort" on one tab and "filter" on another.
 *
 * All sort/filter *logic* stays in the parent panel — this component only fires
 * callbacks and renders the provided options. Renders nothing when a tab has
 * neither slot.
 */
export function ListControls({ filter, sort }: ListControlsProps) {
    if (!filter && !sort) return null;
    return (
        <PanelControls className="justify-end">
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
