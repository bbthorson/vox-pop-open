import React from 'react';
import { View, TouchableOpacity, StyleSheet } from 'react-native';
import { Play, Pause } from 'lucide-react-native';
import { useAudioPlayback } from '../../hooks/useAudioPlayback';
import { ProgressRing } from './ProgressRing';
import { colors } from '../../theme';

interface ListenDotProps {
    audioUrl: string;
    size: number;
}

/**
 * ListenDot — Audio playback UI for the circular dot container.
 *
 * Mobile port of the web ListenDot. Displays a centered play/pause
 * icon with a ProgressRing overlay showing playback position.
 *
 * States:
 *   idle    — Play icon centered, no ring visible
 *   playing — Pause icon centered, ProgressRing shows progress
 *
 * On playback end the component resets to idle.
 */
export function ListenDot({ audioUrl, size }: ListenDotProps) {
    const { isPlaying, progress, togglePlayback } = useAudioPlayback(audioUrl);

    const iconSize = Math.round(size * 0.28);

    return (
        <View style={[styles.container, { width: size, height: size }]}>
            {/* Progress ring overlay — visible when there is progress */}
            {progress > 0 && (
                <View style={styles.ringOverlay}>
                    <ProgressRing
                        size={size}
                        progress={progress}
                        strokeWidth={3}
                        color={colors.primary}
                    />
                </View>
            )}

            {/* Play / Pause button */}
            <TouchableOpacity
                onPress={togglePlayback}
                style={styles.button}
                activeOpacity={0.7}
                accessibilityLabel={isPlaying ? 'Pause' : 'Play prompt audio'}
                accessibilityRole="button"
            >
                {isPlaying ? (
                    <Pause
                        size={iconSize}
                        color={colors.primary}
                        fill={colors.primary}
                    />
                ) : (
                    <Play
                        size={iconSize}
                        color={colors.primary}
                        fill={colors.primary}
                    />
                )}
            </TouchableOpacity>
        </View>
    );
}

const styles = StyleSheet.create({
    container: {
        justifyContent: 'center',
        alignItems: 'center',
    },
    ringOverlay: {
        ...StyleSheet.absoluteFillObject,
        justifyContent: 'center',
        alignItems: 'center',
    },
    button: {
        justifyContent: 'center',
        alignItems: 'center',
    },
});
