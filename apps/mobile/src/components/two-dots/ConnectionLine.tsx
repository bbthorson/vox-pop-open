import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { colors, fonts, spacing } from '../../theme';

interface ConnectionLineProps {
    /** Prompt title */
    title: string;
    /** Optional prompt description */
    description?: string | null;
}

/**
 * ConnectionLine — Prompt info displayed between the two dots.
 *
 * Renders: vertical line -> title (bold, centered, max 2 lines) ->
 * optional description (muted, centered, max 2 lines) -> vertical line.
 *
 * Port of the web TwoDotsLayout connection area, without animations.
 */
export function ConnectionLine({ title, description }: ConnectionLineProps) {
    return (
        <View style={styles.container}>
            <View style={styles.line} />

            <View style={styles.textContainer}>
                <Text style={styles.title} numberOfLines={2}>
                    {title}
                </Text>
                {description ? (
                    <Text style={styles.description} numberOfLines={2}>
                        {description}
                    </Text>
                ) : null}
            </View>

            <View style={styles.line} />
        </View>
    );
}

const styles = StyleSheet.create({
    container: {
        alignItems: 'center',
        paddingVertical: spacing.sm,
    },
    line: {
        width: 1,
        height: 16,
        backgroundColor: colors.border,
    },
    textContainer: {
        alignItems: 'center',
        paddingHorizontal: spacing.sm,
        paddingVertical: spacing.sm,
    },
    title: {
        fontSize: fonts.lg,
        fontWeight: '700',
        color: colors.foreground,
        textAlign: 'center',
        lineHeight: fonts.lg * 1.3,
    },
    description: {
        fontSize: fonts.sm,
        color: colors.mutedForeground,
        textAlign: 'center',
        marginTop: 4,
        lineHeight: fonts.sm * 1.4,
    },
});
