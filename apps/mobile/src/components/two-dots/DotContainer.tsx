import React from 'react';
import { View, Text, Animated, StyleSheet } from 'react-native';
import { colors, fonts } from '../../theme';

/** Minimum dot size (px) at which labels are shown */
const DOT_LABEL_MIN = 140;

interface DotContainerProps {
    children: React.ReactNode;
    /** 'filled' for listen dot (has content), 'empty' for reply dot (awaiting content) */
    variant: 'filled' | 'empty';
    /** Dot diameter in pixels */
    size: number;
    /** Action label shown inside the dot (e.g., "LISTEN", "REPLY") */
    label?: string;
    /** Where the label sits inside the circle */
    labelPosition?: 'top' | 'bottom';
}

/**
 * DotContainer — Circular container for interactive content (listen or reply).
 *
 * Port of the web TwoDotsLayout DotContainer. Two variants communicate content state:
 * - `filled`: Has content (listen dot) — background fill, heavier border, shadow
 * - `empty`: Awaiting content (reply dot) — lighter border, minimal background
 *
 * Uses Animated.View with layout animation for smooth size transitions.
 * Labels render inside the dot, positioned at top or bottom 18% from edge.
 * Labels are hidden when size < 140 (too cramped).
 */
export function DotContainer({
    children,
    variant,
    size,
    label,
    labelPosition = 'bottom',
}: DotContainerProps) {
    const isFilled = variant === 'filled';
    const showLabel = !!label && size >= DOT_LABEL_MIN;

    // Position label 18% from the edge
    const labelOffset = Math.round(size * 0.18);

    return (
        <Animated.View
            style={[
                styles.container,
                {
                    width: size,
                    height: size,
                    borderRadius: size / 2,
                },
                isFilled ? styles.filled : styles.empty,
            ]}
        >
            <View style={styles.content}>
                {children}
            </View>

            {showLabel && (
                <Text
                    style={[
                        styles.label,
                        labelPosition === 'top'
                            ? { top: labelOffset }
                            : { bottom: labelOffset },
                    ]}
                >
                    {label}
                </Text>
            )}
        </Animated.View>
    );
}

const styles = StyleSheet.create({
    container: {
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden',
    },
    filled: {
        borderWidth: 2,
        borderColor: colors.border,
        backgroundColor: colors.background,
        shadowColor: colors.shadow,
        shadowOffset: { width: 0, height: 4 },
        shadowOpacity: 0.15,
        shadowRadius: 8,
        elevation: 4,
    },
    empty: {
        borderWidth: 2,
        borderColor: colors.borderLight,
        backgroundColor: 'rgba(255, 255, 255, 0.2)',
        shadowColor: colors.shadow,
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.1,
        shadowRadius: 4,
        elevation: 2,
    },
    content: {
        width: '100%',
        height: '100%',
        alignItems: 'center',
        justifyContent: 'center',
    },
    label: {
        position: 'absolute',
        left: 0,
        right: 0,
        textAlign: 'center',
        fontSize: fonts.xs,
        fontWeight: '600',
        letterSpacing: 3,
        textTransform: 'uppercase',
        color: colors.mutedForeground,
        opacity: 0.5,
    },
});
