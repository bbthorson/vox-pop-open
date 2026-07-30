import React from 'react';
import { cn } from '@/lib/cn';
import { Text, View } from '@/tw';

export type BadgeVariant = 'default' | 'secondary' | 'destructive' | 'outline';

export interface BadgeProps {
    variant?: BadgeVariant;
    /** Extra classes for the pill container. */
    className?: string;
    /** Extra classes for the label. Colour lives here, not on the container. */
    textClassName?: string;
    children?: React.ReactNode;
}

/**
 * Port of `packages/ui/src/components/ui/badge.tsx`.
 *
 * The one structural change: web puts foreground colour on the container and
 * lets it cascade to the text. **Text colour does not inherit through a `View`
 * on React Native** — only through nested `<Text>` — so the variant is split
 * into a container half and a text half. Callers restyling a badge need
 * `textClassName` for anything text-coloured; `className` alone would land on
 * the `View` and do nothing.
 */
const containerVariants: Record<BadgeVariant, string> = {
    default: 'border-transparent bg-primary',
    secondary: 'border-transparent bg-secondary',
    destructive: 'border-transparent bg-destructive',
    outline: 'border-border',
};

const textVariants: Record<BadgeVariant, string> = {
    default: 'text-primary-foreground',
    secondary: 'text-secondary-foreground',
    destructive: 'text-destructive-foreground',
    outline: 'text-foreground',
};

export function Badge({ variant = 'default', className, textClassName, children }: BadgeProps) {
    return (
        <View
            className={cn(
                'flex-row items-center rounded-full border px-2.5 py-0.5',
                containerVariants[variant],
                className,
            )}
        >
            <Text className={cn('text-xs font-semibold', textVariants[variant], textClassName)}>
                {children}
            </Text>
        </View>
    );
}
