import React, { useState } from 'react';
import { ChevronDown } from 'lucide-react-native';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { Pressable, Text } from '@/tw';
import { ActionSheet } from './ActionSheet';

export interface PickerOption {
    value: string;
    label: string;
}

export interface SheetPickerProps {
    /** Announced to TalkBack — the picker has no visible `<label>` partner. */
    accessibilityLabel: string;
    /** Optional heading on the sheet, usually the same words as the label. */
    title?: string;
    value: string;
    onChange: (value: string) => void;
    options: readonly PickerOption[];
    className?: string;
    testID?: string;
}

/**
 * The replacement for `packages/ui`'s `select`.
 *
 * Radix's `Select` renders a floating listbox with roving focus and typeahead
 * — none of which exist on a touch screen. The trigger keeps its shape (a
 * bordered control showing the current value and a chevron); the popup becomes
 * an {@link ActionSheet} with the selected option checked.
 *
 * The `value`/`onChange`/`options` contract is unchanged from web's
 * `ListSelectControl`, which is what lets the per-tab descriptors in
 * `config/dashboard-controls.ts` be copied across without reshaping.
 */
export function SheetPicker({
    accessibilityLabel,
    title,
    value,
    onChange,
    options,
    className,
    testID,
}: SheetPickerProps) {
    const [isOpen, setIsOpen] = useState(false);
    const colors = useThemeColors();

    // An unmatched value renders as the raw value rather than blank: a picker
    // that has silently lost its selection should look wrong, not empty.
    const selected = options.find((option) => option.value === value);

    return (
        <>
            <Pressable
                accessibilityRole="button"
                accessibilityLabel={accessibilityLabel}
                accessibilityValue={{ text: selected?.label ?? value }}
                testID={testID}
                onPress={() => setIsOpen(true)}
                className={cn(
                    'h-9 flex-row items-center gap-1.5 rounded-xl border border-input bg-background px-3 active:bg-accent/10',
                    className,
                )}
            >
                {/* `shrink` so a long label truncates inside a width-capped
                    trigger instead of widening it past the row. */}
                <Text className="shrink text-sm text-foreground" numberOfLines={1}>
                    {selected?.label ?? value}
                </Text>
                <ChevronDown size={14} color={colors.mutedForeground} />
            </Pressable>

            <ActionSheet
                visible={isOpen}
                onClose={() => setIsOpen(false)}
                title={title ?? accessibilityLabel}
                items={options.map((option) => ({
                    key: option.value,
                    label: option.label,
                    selected: option.value === value,
                    onPress: () => onChange(option.value),
                }))}
            />
        </>
    );
}
