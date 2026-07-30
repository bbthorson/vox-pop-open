import React from 'react';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { TextInput, View } from '@/tw';
import type { TextInputProps } from '@/tw';

export type InputSize = 'default' | 'sm' | 'focus';

export interface InputProps extends Omit<TextInputProps, 'className'> {
    inputSize?: InputSize;
    /** Rendered inside the field, before the text (a search glyph, a country code). */
    leftSlot?: React.ReactNode;
    /** Rendered inside the field, after the text (a clear button, a unit). */
    rightSlot?: React.ReactNode;
    className?: string;
    /** Extra classes for the `TextInput` itself, inside the framed container. */
    inputClassName?: string;
}

/**
 * Port of `packages/ui/src/components/ui/input.tsx`.
 *
 * The size scale is carried over verbatim, including the `default` height of
 * 12 — web's comment notes `text-base` there prevents iOS zoom-on-focus, which
 * is a browser behaviour, but the 48px target is the reason to keep it anyway.
 *
 * **The border lives on a wrapping `View`, not the `TextInput`.** Android
 * renders its own underline and padding inside a bordered `TextInput`, so
 * framing the field and letting the input fill it is the only way the slots
 * and the border agree on where the edge is. `inputClassName` reaches the
 * inner control for the rare case that needs it.
 */
const sizeVariants: Record<InputSize, string> = {
    default: 'h-12 rounded-xl px-4',
    sm: 'h-9 rounded-xl px-3',
    focus: 'h-14 rounded-xl border-muted-foreground/20 px-4',
};

const textSizeVariants: Record<InputSize, string> = {
    default: 'text-base',
    sm: 'text-sm',
    focus: 'text-lg',
};

export function Input({
    inputSize = 'default',
    leftSlot,
    rightSlot,
    editable,
    className,
    inputClassName,
    ...props
}: InputProps) {
    const colors = useThemeColors();

    return (
        <View
            className={cn(
                'w-full flex-row items-center gap-2 border border-border bg-background',
                sizeVariants[inputSize],
                editable === false && 'opacity-50',
                className,
            )}
        >
            {leftSlot}
            <TextInput
                editable={editable}
                // A colour string, not a class — there is no `placeholder:`
                // variant on native, so this is one of the sites
                // `useThemeColors()` exists for.
                placeholderTextColor={colors.mutedForeground}
                className={cn(
                    'flex-1 text-foreground',
                    textSizeVariants[inputSize],
                    // Android gives TextInput vertical padding of its own,
                    // which pushes the text off-centre inside a fixed-height
                    // frame. Zeroing it lets `items-center` do the centring.
                    'p-0',
                    inputClassName,
                )}
                {...props}
            />
            {rightSlot}
        </View>
    );
}
