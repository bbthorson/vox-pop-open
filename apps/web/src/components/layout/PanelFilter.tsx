'use client';

import React from 'react';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@vox-pop/ui/components/ui/select';

export interface ListControlOption {
    value: string;
    label: string;
}

/** One picker slot in a {@link PanelHeader}'s trailing cluster. */
export interface PanelFilterControl {
    /** Stable id, wired to the trigger so tests and labels can find it. */
    id: string;
    /**
     * Names the control ("View", "Sort"). Not rendered — the trigger already
     * shows the current value, which is what the label was disambiguating.
     * Becomes the trigger's accessible name.
     */
    label: string;
    value: string;
    onChange: (value: string) => void;
    options: readonly ListControlOption[];
}

/**
 * A filter or sort picker that lives *in* the panel header's trailing slot,
 * rather than in a row of its own beneath it.
 *
 * This replaces `ListControls`/`PanelControls`, which drew a third bar under
 * the header purely to hold one or two selects. On a phone that bar cost ~48px
 * — a reply and a half of list — for a control most sessions never touch.
 *
 * **The visible `<label>` is gone**, which is the one thing lost in the move: a
 * "Sort" or "View" caption plus a trigger does not fit beside a title and a
 * search affordance at 360dp. apps/mobile's port had already dropped the same
 * label for the same reason, so the two surfaces now agree rather than web
 * keeping a caption mobile could never afford. The label survives as the
 * accessible name, so nothing is lost to a screen reader.
 *
 * Borderless and transparent by design: inside a header this is chrome, not a
 * form field, and a boxed select in a 48px bar reads as an input the user is
 * meant to fill in.
 */
export function PanelFilter({ control }: { control: PanelFilterControl }) {
    return (
        <Select value={control.value} onValueChange={control.onChange}>
            <SelectTrigger
                id={control.id}
                aria-label={control.label}
                className="h-8 w-auto gap-1 border-none bg-transparent px-2 text-xs shadow-none hover:bg-primary/10 focus:ring-1"
            >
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
    );
}
