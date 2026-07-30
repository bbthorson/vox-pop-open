import React, { useEffect } from 'react';
import {
    useAnimatedStyle,
    useSharedValue,
    withRepeat,
    withTiming,
} from 'react-native-reanimated';
import { cn } from '@/lib/cn';
import { AnimatedView } from '@/tw/animated';

export interface SkeletonProps {
    className?: string;
    testID?: string;
}

/**
 * Port of `packages/ui/src/components/ui/skeleton.tsx`. Size it with classes,
 * as on web: `<Skeleton className="h-4 w-32" />`.
 *
 * Web gets the shimmer from Tailwind's `animate-pulse`, a CSS keyframe
 * animation. react-native-css can compile keyframes, but a loading list mounts
 * a dozen of these at once and Reanimated runs the interpolation on the UI
 * thread — where a placeholder animation belongs, since the JS thread during a
 * skeleton is busy doing the fetch the skeleton is standing in for. Same 2s
 * cadence and opacity floor as Tailwind's `pulse`.
 */
export function Skeleton({ className, testID }: SkeletonProps) {
    const opacity = useSharedValue(1);

    useEffect(() => {
        // `-1` repeats forever; `true` reverses, giving 1 → 0.4 → 1 per cycle.
        opacity.value = withRepeat(withTiming(0.4, { duration: 1000 }), -1, true);
    }, [opacity]);

    const animatedStyle = useAnimatedStyle(() => ({ opacity: opacity.value }));

    return (
        <AnimatedView
            testID={testID}
            className={cn('rounded-md bg-muted', className)}
            style={animatedStyle}
        />
    );
}
