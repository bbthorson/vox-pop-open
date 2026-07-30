import React from 'react';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { TextInput } from '@/tw';
import type { TextInputProps } from '@/tw';

export interface TextareaProps extends Omit<TextInputProps, 'className' | 'multiline'> {
    className?: string;
}

/**
 * Port of `packages/ui/src/components/ui/textarea.tsx`.
 *
 * A `<textarea>` is a distinct element on web; here it is a `TextInput` with
 * `multiline`. It stays a separate component rather than a prop on
 * {@link Input} because the two differ in more than one flag — no fixed height,
 * no slot row, and `textAlignVertical` has to be forced.
 */
export function Textarea({ className, editable, ...props }: TextareaProps) {
    const colors = useThemeColors();

    return (
        <TextInput
            multiline
            // Android centres multiline text vertically by default, so a
            // two-line note starts halfway down an 80px box. Web's `<textarea>`
            // is top-aligned; this restores that.
            textAlignVertical="top"
            editable={editable}
            placeholderTextColor={colors.mutedForeground}
            className={cn(
                'min-h-[80px] w-full rounded-md border border-border bg-background px-4 py-3 text-base text-foreground',
                editable === false && 'opacity-50',
                className,
            )}
            {...props}
        />
    );
}
