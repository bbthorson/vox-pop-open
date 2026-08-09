import React from 'react';
import { cn } from '@/lib/cn';
import { barHeightPercent } from '@/lib/recording-levels';
import { View } from '@/tw';

export interface RecordingWaveformProps {
    /** Levels in `0..1`, oldest first. From `useAudioRecorder().levels`. */
    levels: readonly number[];
    /** Live bars are tinted; a stopped waveform goes quiet. */
    isRecording: boolean;
    className?: string;
    testID?: string;
}

/**
 * The live input-level meter.
 *
 * A scrolling level history, not a rendering of the audio: each bar is one
 * 100ms poll of the microphone, newest on the right. That is what makes it
 * useful during capture — it answers "is the mic hearing me", which a static
 * waveform of a finished file cannot.
 *
 * **Deliberately not animated.** The deleted `AudioWaveform` (b49cae88) drove 35
 * `Animated.Value`s with `useNativeDriver: false`, because a height animation
 * has to run through layout — 35 layout passes per frame, on the JS thread,
 * while a microphone is being sampled. The bars already move ten times a second
 * from real data; interpolating between those samples adds cost and invents
 * detail that was never measured. Plain `View`s with a percentage height are
 * both cheaper and more honest.
 *
 * The heights are percentages of the container, so the meter fills whatever box
 * it is given without measuring itself.
 */
export function RecordingWaveform({
    levels,
    isRecording,
    className,
    testID,
}: RecordingWaveformProps) {
    return (
        <View
            // Decorative: the elapsed clock beside it is the accessible readout
            // of recording state, and a bar chart repeating ten times a second
            // would flood TalkBack with nothing anyone can act on.
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            testID={testID}
            className={cn('h-20 flex-row items-center justify-center gap-0.5', className)}
        >
            {levels.map((level, index) => (
                <View
                    // Positional keys are correct here: the array is a
                    // fixed-length ring where index IS the bar's identity —
                    // values shift left through stable slots.
                    key={index}
                    className={cn(
                        'flex-1 rounded-full',
                        isRecording ? 'bg-primary' : 'bg-muted-foreground/30',
                    )}
                    style={{ height: `${barHeightPercent(level)}%` }}
                />
            ))}
        </View>
    );
}
