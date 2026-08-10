import React from 'react';
import { SheetPicker, type PickerOption } from './SheetPicker';

export type ListControlOption = PickerOption;

/** One picker slot in a {@link PanelHeader}'s trailing cluster. */
export interface PanelFilterControl {
    /**
     * Stable identity for the slot. On web this is the `htmlFor`/`id` pair
     * wiring the visible label to the trigger; here it survives as a `testID`,
     * so the per-tab descriptors still copy across unchanged.
     */
    id: string;
    /**
     * Names the control ("View", "Sort", "Prompt"). Not rendered — the trigger
     * already shows the current value. Becomes the picker's accessible name and
     * the sheet's heading.
     */
    label: string;
    value: string;
    onChange: (value: string) => void;
    options: readonly ListControlOption[];
}

/**
 * Port of `apps/web/src/components/layout/PanelFilter.tsx` — a filter or sort
 * picker that lives *in* the panel header's trailing slot, replacing the
 * `ListControls` row that used to sit beneath it.
 *
 * Dropping that row is worth more here than on web: mobile stacked the tab
 * navigator's own header, a `PanelHeader` holding nothing but a search field,
 * and this row of pickers — three bars before the first voicemail, on the
 * narrowest surface the app ships to.
 *
 * The visible caption was already gone in the `ListControls` port for width
 * reasons; web has now dropped it too, so the two surfaces agree rather than
 * web keeping a label mobile could never afford.
 */
export function PanelFilter({ control }: { control: PanelFilterControl }) {
    return (
        <SheetPicker
            // Two pickers can out-measure a 360dp row — a prompt title is
            // arbitrary user text — so they shrink rather than push each other
            // off the edge. The trigger's own `numberOfLines={1}` does the
            // truncating once it has a bounded width to truncate within.
            className="shrink"
            testID={control.id}
            accessibilityLabel={control.label}
            title={control.label}
            value={control.value}
            onChange={control.onChange}
            options={control.options}
        />
    );
}
