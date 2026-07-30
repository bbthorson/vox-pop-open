import React from 'react';
import { cn } from '@/lib/cn';
import { View } from '@/tw';

export interface SeparatorProps {
    orientation?: 'horizontal' | 'vertical';
    className?: string;
}

/**
 * Port of `packages/ui/src/components/ui/separator.tsx`.
 *
 * Radix's `decorative` prop is gone: it toggles between `role="separator"` and
 * `role="none"`, and every use in this product is decorative. React Native's
 * accessibility tree ignores unannotated `View`s already, so the default is
 * what the prop was for.
 *
 * `h-px` is a real hairline here rather than the 1/2-pixel a browser rounds.
 * At 3x density that is thinner than web's — deliberate, and consistent with
 * the existing list dividers in the tab screens.
 */
export function Separator({ orientation = 'horizontal', className }: SeparatorProps) {
    return (
        <View
            className={cn(
                'bg-border',
                orientation === 'horizontal' ? 'h-px w-full' : 'h-full w-px',
                className,
            )}
        />
    );
}
