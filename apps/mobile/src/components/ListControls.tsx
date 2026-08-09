import React from 'react';
import { View } from '@/tw';
import { SheetPicker, type PickerOption } from './SheetPicker';

export type ListControlOption = PickerOption;

/** One picker slot — used for both the sort and the filter control. */
export interface ListSelectControl {
    /**
     * Stable identity for the slot. On web this is the `htmlFor`/`id` pair
     * wiring the visible label to the trigger; here it survives as a `testID`,
     * so the per-tab descriptors in `config/dashboard-controls.ts` still copy
     * across unchanged.
     */
    id: string;
    label: string;
    value: string;
    onChange: (value: string) => void;
    options: readonly ListControlOption[];
    accessibilityLabel?: string;
}

export interface ListControlsProps {
    /**
     * Filter slots ("what's shown"), rendered left to right.
     *
     * An array where web takes a single control. The Replies tab needs two —
     * the composed view and, for multi-prompt accounts, the prompt scope — and
     * web puts the second one on each row as a tappable chip. A 360dp row has
     * no space for a chip that is also a control, so both filters come up here
     * instead. Pass one-element arrays elsewhere; the row still renders
     * right-aligned either way.
     */
    filters?: readonly ListSelectControl[];
    /** Optional sort slot ("how it's ordered"). */
    sort?: ListSelectControl;
}

/**
 * Port of `apps/web/src/components/layout/ListControls.tsx` — the filter/sort
 * row directly under {@link PanelHeader}. Search is deliberately *not* here;
 * it lives in the header so the affordance sits in the same place on Prompts,
 * Replies and Relationships.
 *
 * All sort/filter *logic* stays in the parent panel, as on web. This renders
 * the provided options and fires callbacks, and renders nothing when a tab has
 * neither slot.
 *
 * **The visible `<label>` is dropped.** Web pairs each select with a small
 * text label ("Sort", "Show"). Two labels plus two triggers do not fit at
 * 360dp, so the label becomes the picker's `accessibilityLabel` and the
 * sheet's heading — the trigger already shows the current value, which is the
 * information the label was disambiguating.
 */
export function ListControls({ filters = [], sort }: ListControlsProps) {
    if (filters.length === 0 && sort == null) return null;

    return (
        <View className="flex-row items-center justify-end gap-2 border-b border-border px-4 py-2">
            {/* Filters ("what") before sort ("how"), matching web's order. */}
            {filters.map((filter) => (
                <ControlPicker key={filter.id} control={filter} />
            ))}
            {sort != null && <ControlPicker control={sort} />}
        </View>
    );
}

function ControlPicker({ control }: { control: ListSelectControl }) {
    return (
        <SheetPicker
            // Two pickers can out-measure a 360dp row — a prompt title is
            // arbitrary user text — so they shrink rather than push each other
            // off the edge. The trigger's own `numberOfLines={1}` does the
            // truncating once it has a bounded width to truncate within.
            className="shrink"
            testID={control.id}
            accessibilityLabel={control.accessibilityLabel ?? control.label}
            title={control.label}
            value={control.value}
            onChange={control.onChange}
            options={control.options}
        />
    );
}
