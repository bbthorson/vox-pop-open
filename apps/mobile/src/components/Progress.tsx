import React from 'react';
import { cn } from '@/lib/cn';
import { View } from '@/tw';

export interface ProgressProps {
    /** 0–100. Values outside the range are clamped. */
    value?: number;
    accessibilityLabel?: string;
    /** Extra classes for the track. */
    className?: string;
    /** Extra classes for the filled indicator. */
    indicatorClassName?: string;
    testID?: string;
}

/** Clamp into 0–100 so a bad value can't render a bar wider than its track. */
function clampPercent(value: number | undefined): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
    return Math.min(100, Math.max(0, value));
}

/**
 * Port of `packages/ui/src/components/ui/progress.tsx`.
 *
 * Web fills the track with a full-width indicator pushed left by
 * `translateX(-(100 - value)%)` — a transform trick that avoids animating
 * `width` in a browser's layout engine. Yoga has no such cost and percentage
 * widths are cheap, so the indicator is simply `width: n%`. Same visual, and
 * it survives a right-to-left layout, which the transform version does not.
 *
 * The ARIA attributes become RN's `accessibilityValue`, which TalkBack reads
 * as a percentage.
 */
export function Progress({
    value,
    accessibilityLabel,
    className,
    indicatorClassName,
    testID,
}: ProgressProps) {
    const percent = clampPercent(value);

    return (
        <View
            accessibilityRole="progressbar"
            accessibilityLabel={accessibilityLabel}
            accessibilityValue={{ min: 0, max: 100, now: Math.round(percent) }}
            testID={testID}
            className={cn('h-4 w-full overflow-hidden rounded-full bg-secondary', className)}
        >
            <View
                className={cn('h-full bg-primary', indicatorClassName)}
                style={{ width: `${percent}%` }}
            />
        </View>
    );
}
