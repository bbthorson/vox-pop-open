import React from 'react';
import { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { cn } from '@/lib/cn';
import { View } from '@/tw';
import { AnimatedView } from '@/tw/animated';

export interface StepProgressBarProps {
    /** 0–100. */
    value: number;
    accessibilityLabel?: string;
    className?: string;
}

/**
 * Port of `packages/ui/src/components/ui/step-progress-bar.tsx` — the thin rail
 * across the top of a multi-step flow (prompt creation, onboarding).
 *
 * Web animates the fill with framer-motion. framer-motion is DOM-only, so the
 * same 300ms ease becomes a Reanimated `withTiming`. Distinct from
 * {@link Progress}: this one is a 1px rail positioned by its parent and it
 * animates between steps, where `Progress` is a static inline bar.
 */
export function StepProgressBar({ value, accessibilityLabel, className }: StepProgressBarProps) {
    const percent = Math.min(100, Math.max(0, Number.isFinite(value) ? value : 0));
    const width = useSharedValue(percent);

    // Assigning during render is intentional and is Reanimated's documented
    // pattern for a value driven by a prop: an effect would land one frame
    // late, and on a step change that reads as the rail lagging the screen.
    width.value = withTiming(percent, { duration: 300 });

    const animatedStyle = useAnimatedStyle(() => ({ width: `${width.value}%` }));

    return (
        <View
            accessibilityRole="progressbar"
            accessibilityLabel={accessibilityLabel ?? 'Progress'}
            accessibilityValue={{ min: 0, max: 100, now: Math.round(percent) }}
            className={cn('absolute left-0 top-0 z-10 h-1 w-full bg-primary/20', className)}
        >
            <AnimatedView className="h-full bg-primary" style={animatedStyle} />
        </View>
    );
}
