import React from 'react';
import { Search, X } from 'lucide-react-native';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { Pressable } from '@/tw';
import { Input } from './Input';

/**
 * The text field itself. Rendered by {@link PanelSearch} once search has been
 * opened — the collapsed magnifier and the Cancel affordance live there. Same
 * contract as `apps/web/src/components/layout/PanelSearchInput.tsx` so the
 * per-tab call sites port unchanged.
 */
export interface PanelSearchControl {
    value: string;
    onChange: (value: string) => void;
    placeholder?: string;
    accessibilityLabel?: string;
}

export function PanelSearchInput({
    value,
    onChange,
    placeholder = 'Search…',
    accessibilityLabel,
    className,
    autoFocus,
}: PanelSearchControl & {
    className?: string;
    /** Focus on mount. {@link PanelSearch} sets this so opening raises the keyboard. */
    autoFocus?: boolean;
}) {
    const colors = useThemeColors();

    return (
        <Input
            inputSize="sm"
            accessibilityLabel={accessibilityLabel ?? placeholder}
            placeholder={placeholder}
            // Default to '' so a parent passing undefined during a loading
            // state can't flip this from uncontrolled to controlled.
            value={value ?? ''}
            onChangeText={onChange}
            // Search text is never a proper noun by default, and autocorrect
            // rewriting a handle mid-query is worse than no help at all.
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
            autoFocus={autoFocus}
            // Android's magnifier + "x" in the keyboard bar is not offered for
            // a plain text field, so the clear affordance is ours to draw.
            clearButtonMode="never"
            className={cn('flex-1', className)}
            leftSlot={<Search size={14} color={colors.mutedForeground} />}
            rightSlot={
                value.length > 0 ? (
                    <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Clear search"
                        onPress={() => onChange('')}
                        // The glyph is 14px; the hitSlop brings the touch
                        // target up to roughly 44px without widening the row.
                        hitSlop={12}
                    >
                        <X size={14} color={colors.mutedForeground} />
                    </Pressable>
                ) : undefined
            }
        />
    );
}
