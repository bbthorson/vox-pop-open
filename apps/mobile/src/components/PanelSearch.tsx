import React, { useCallback } from 'react';
import { Search } from 'lucide-react-native';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { Pressable, Text } from '@/tw';
import { PanelSearchInput } from './PanelSearchInput';

export interface PanelSearchProps {
    /** Whether the field is showing. Owned by the screen — see the note below. */
    open: boolean;
    onOpenChange: (open: boolean) => void;
    value: string;
    onChange: (value: string) => void;
    /**
     * Names the scope being searched — "Search Inbox", "Search Relationships".
     * Used as the placeholder *and* as the collapsed button's accessible name,
     * so the affordance says what it will search before it is opened.
     */
    label: string;
}

/**
 * Port of `apps/web/src/components/layout/PanelSearch.tsx` — a magnifier that
 * expands into a field filling the panel header.
 *
 * As on web, the open flag lives in the screen rather than in here, so the
 * filter pickers beside it are genuinely unmounted while search is open instead
 * of being covered by an overlay that leaves them in the accessibility tree.
 *
 * **Cancel, not a second ✕.** Web closes with an ✕ button beside the field.
 * Here {@link PanelSearchInput} already draws its own ✕ to *clear* the query
 * (Android offers no built-in clear affordance for a plain text field), and two
 * adjacent ✕ glyphs meaning "empty this" and "put this away" is a coin toss.
 * A labelled Cancel is both unambiguous and the platform convention.
 */
export function PanelSearch({ open, onOpenChange, value, onChange, label }: PanelSearchProps) {
    const colors = useThemeColors();

    const close = useCallback(() => {
        onChange('');
        onOpenChange(false);
    }, [onChange, onOpenChange]);

    if (!open) {
        return (
            <Pressable
                accessibilityRole="button"
                accessibilityLabel={label}
                onPress={() => onOpenChange(true)}
                hitSlop={12}
                className="-ml-1 rounded-full p-1.5 active:bg-accent/10"
                testID="panel-search-open"
            >
                <Search size={20} color={colors.foreground} />
            </Pressable>
        );
    }

    return (
        <>
            <PanelSearchInput
                value={value}
                onChange={onChange}
                placeholder={label}
                accessibilityLabel={label}
                autoFocus
            />
            <Pressable
                accessibilityRole="button"
                accessibilityLabel="Cancel search"
                onPress={close}
                hitSlop={12}
                testID="panel-search-close"
            >
                <Text className="text-sm text-muted-foreground">Cancel</Text>
            </Pressable>
        </>
    );
}
