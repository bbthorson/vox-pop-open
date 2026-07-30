import React from 'react';
import { cn } from '@/lib/cn';
import { Text } from '@/tw';

export interface LabelProps {
    className?: string;
    children?: React.ReactNode;
}

/**
 * Port of `packages/ui/src/components/ui/label.tsx`.
 *
 * Radix's `Label` is a `<label htmlFor>` — it associates text with a control
 * so clicking the text focuses the field and a screen reader announces the two
 * together. React Native has no `htmlFor`; the equivalent is an
 * `accessibilityLabel` on the control itself. So this is deliberately just
 * styled text, and **a labelled field needs `accessibilityLabel` on its
 * `Input` as well** — the visible label alone does not name it to TalkBack.
 */
export function Label({ className, children }: LabelProps) {
    return (
        <Text className={cn('text-sm font-medium text-foreground', className)}>{children}</Text>
    );
}
