import React, { useCallback, useRef } from 'react';
import { View, StyleSheet, Pressable, LayoutChangeEvent } from 'react-native';
import { colors } from '../theme';

const BAR_WIDTH = 3;
const BAR_GAP = 2;
const MIN_BAR_HEIGHT = 2;
const DEFAULT_HEIGHT = 40;

interface PlaybackWaveformProps {
    peaks: number[];
    progress: number;
    height?: number;
    onSeek?: (progress: number) => void;
}

export default function PlaybackWaveform({
    peaks,
    progress,
    height = DEFAULT_HEIGHT,
    onSeek,
}: PlaybackWaveformProps) {
    const widthRef = useRef(0);

    const handleLayout = useCallback((e: LayoutChangeEvent) => {
        widthRef.current = e.nativeEvent.layout.width;
    }, []);

    const handlePress = useCallback(
        (e: { nativeEvent: { locationX: number } }) => {
            if (!onSeek || widthRef.current === 0) return;
            const seekProgress = Math.max(0, Math.min(1, e.nativeEvent.locationX / widthRef.current));
            onSeek(seekProgress);
        },
        [onSeek],
    );

    const progressIndex = Math.floor(progress * peaks.length);

    return (
        <Pressable
            onPress={handlePress}
            onLayout={handleLayout}
            style={[styles.container, { height }]}
        >
            {peaks.map((peak, i) => {
                const barHeight = Math.max(MIN_BAR_HEIGHT, peak * height);
                const isPast = i <= progressIndex;
                return (
                    <View
                        key={i}
                        style={[
                            styles.bar,
                            {
                                height: barHeight,
                                backgroundColor: isPast ? colors.primary : colors.border,
                            },
                        ]}
                    />
                );
            })}
        </Pressable>
    );
}

const styles = StyleSheet.create({
    container: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: BAR_GAP,
    },
    bar: {
        width: BAR_WIDTH,
        borderRadius: BAR_WIDTH / 2,
    },
});
