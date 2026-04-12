import React from 'react';
import { View, useWindowDimensions, StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { DotContainer } from './DotContainer';
import { ConnectionLine } from './ConnectionLine';
import { ListenDot } from './ListenDot';
import { ReplyDot } from './ReplyDot';
import { spacing } from '../../theme';

/**
 * Chrome constants — fixed vertical space consumed by non-dot elements.
 *
 * Mirrors the web TwoDotsLayout CHROME object.
 * Safe area insets are added dynamically (they vary by device).
 */
const CHROME = {
    /** ConnectionLine (lines + text + padding) */
    connection: 120,
    /** Padding, gaps, and breathing room */
    padding: 48,
} as const;

/** Minimum dot size — don't go smaller than this */
const DOT_MIN = 112;
/** Maximum dot size — don't grow beyond this */
const DOT_MAX = 224;

interface TwoDotsLayoutProps {
    /** Prompt title shown between the dots */
    title: string;
    /** Optional prompt description */
    description?: string | null;
    /** Audio URL for the listen dot */
    audioUrl: string;
    /** Called when the user accepts a recording in the reply dot */
    onReplyAccept: (uri: string) => void;
}

/**
 * TwoDotsLayout — Full-screen two-dots layout for the mobile public prompt page.
 *
 * Replicates the web's branded two-dots UI:
 *   [ListenDot]  ← filled circle, audio playback
 *   ---title---  ← connection line with prompt info
 *   [ReplyDot]   ← empty circle, recording flow
 *
 * Dots size dynamically to fill available viewport height (minus safe area + chrome).
 * Each dot gets half the remaining space, clamped to [112, 224]px.
 */
export function TwoDotsLayout({
    title,
    description,
    audioUrl,
    onReplyAccept,
}: TwoDotsLayoutProps) {
    const { height: windowHeight } = useWindowDimensions();
    const insets = useSafeAreaInsets();

    // Calculate available space for the two dots
    const safeAreaChrome = insets.top + insets.bottom;
    const totalChrome = safeAreaChrome + CHROME.connection + CHROME.padding;
    const availableForDots = windowHeight - totalChrome;
    const dotSize = Math.round(
        Math.max(DOT_MIN, Math.min(DOT_MAX, availableForDots / 2))
    );

    return (
        <View style={[styles.container, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
            {/* Listen Dot — filled */}
            <DotContainer
                variant="filled"
                size={dotSize}
                label="LISTEN"
                labelPosition="top"
            >
                <ListenDot audioUrl={audioUrl} size={dotSize} />
            </DotContainer>

            {/* Connection Line — prompt info between the dots */}
            <ConnectionLine title={title} description={description} />

            {/* Reply Dot — empty */}
            <DotContainer
                variant="empty"
                size={dotSize}
                label="REPLY"
                labelPosition="bottom"
            >
                <ReplyDot size={dotSize} onAccept={onReplyAccept} />
            </DotContainer>
        </View>
    );
}

const styles = StyleSheet.create({
    container: {
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: spacing.lg,
    },
});
