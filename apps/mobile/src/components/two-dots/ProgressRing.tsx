import React, { useEffect, useRef } from 'react';
import { Animated } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import { colors } from '../../theme';

const AnimatedCircle = Animated.createAnimatedComponent(Circle);

interface ProgressRingProps {
    size: number;
    progress: number;
    strokeWidth?: number;
    color?: string;
}

/**
 * ProgressRing — Circular SVG progress indicator.
 *
 * Replaces the web's CSS conic-gradient with an animated
 * strokeDashoffset circle. The arc starts from the top (12 o'clock)
 * via a -90deg rotation on the Svg element.
 */
export function ProgressRing({
    size,
    progress,
    strokeWidth = 3,
    color = colors.primary,
}: ProgressRingProps) {
    const animatedProgress = useRef(new Animated.Value(0)).current;

    const radius = (size - strokeWidth) / 2;
    const circumference = 2 * Math.PI * radius;

    useEffect(() => {
        Animated.timing(animatedProgress, {
            toValue: progress,
            duration: 150,
            useNativeDriver: true,
        }).start();
    }, [progress, animatedProgress]);

    const strokeDashoffset = animatedProgress.interpolate({
        inputRange: [0, 1],
        outputRange: [circumference, 0],
    });

    return (
        <Svg
            width={size}
            height={size}
            style={{ transform: [{ rotate: '-90deg' }] }}
        >
            {/* Background track — faint ring */}
            <Circle
                cx={size / 2}
                cy={size / 2}
                r={radius}
                stroke={color}
                strokeWidth={strokeWidth}
                fill="none"
                opacity={0.1}
            />
            {/* Foreground progress arc */}
            <AnimatedCircle
                cx={size / 2}
                cy={size / 2}
                r={radius}
                stroke={color}
                strokeWidth={strokeWidth}
                fill="none"
                strokeDasharray={circumference}
                strokeDashoffset={strokeDashoffset}
                strokeLinecap="round"
            />
        </Svg>
    );
}
