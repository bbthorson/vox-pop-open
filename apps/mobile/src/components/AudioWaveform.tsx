import { useEffect, useRef, useMemo } from 'react';
import { View, Animated, StyleSheet } from 'react-native';
import { colors } from '../theme';

interface AudioWaveformProps {
    metering: number; // 0-1 normalized level
    isRecording: boolean;
}

const BAR_COUNT = 35;
const BAR_WIDTH = 3;
const BAR_GAP = 2;
const WAVEFORM_HEIGHT = 60;
const MIN_BAR_HEIGHT = 3;

export default function AudioWaveform({ metering, isRecording }: AudioWaveformProps) {
    // Each bar has its own animated value
    const barAnims = useRef<Animated.Value[]>(
        Array.from({ length: BAR_COUNT }, () => new Animated.Value(MIN_BAR_HEIGHT))
    ).current;

    // Pre-compute per-bar random scaling factors for visual variety
    const barFactors = useMemo(
        () => Array.from({ length: BAR_COUNT }, (_, i) => {
            // Bars in the center are taller, edges are shorter (bell curve shape)
            const center = BAR_COUNT / 2;
            const dist = Math.abs(i - center) / center;
            const base = 1 - dist * 0.6;
            // Add some per-bar randomness that stays fixed
            const jitter = 0.7 + Math.sin(i * 7.3) * 0.3;
            return base * jitter;
        }),
        []
    );

    useEffect(() => {
        if (isRecording) {
            // Animate each bar to a height based on metering + its factor
            const animations = barAnims.map((anim, i) => {
                // Add a small per-bar time-varying component for liveliness
                const phaseOffset = Math.sin(Date.now() / 200 + i * 0.8) * 0.15;
                const level = Math.max(0, Math.min(1, metering + phaseOffset));
                const targetHeight = MIN_BAR_HEIGHT + level * barFactors[i] * (WAVEFORM_HEIGHT - MIN_BAR_HEIGHT);

                return Animated.timing(anim, {
                    toValue: targetHeight,
                    duration: 80,
                    useNativeDriver: false, // height animation requires layout
                });
            });

            Animated.parallel(animations).start();
        } else {
            // Reset all bars to minimum
            const animations = barAnims.map((anim) =>
                Animated.timing(anim, {
                    toValue: MIN_BAR_HEIGHT,
                    duration: 300,
                    useNativeDriver: false,
                })
            );
            Animated.parallel(animations).start();
        }
    }, [metering, isRecording, barAnims, barFactors]);

    return (
        <View style={styles.container}>
            {barAnims.map((anim, i) => (
                <Animated.View
                    key={i}
                    style={[
                        styles.bar,
                        {
                            height: anim,
                            backgroundColor: isRecording ? colors.primary : colors.border,
                        },
                    ]}
                />
            ))}
        </View>
    );
}

const styles = StyleSheet.create({
    container: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        height: WAVEFORM_HEIGHT,
        gap: BAR_GAP,
    },
    bar: {
        width: BAR_WIDTH,
        borderRadius: BAR_WIDTH / 2,
    },
});
