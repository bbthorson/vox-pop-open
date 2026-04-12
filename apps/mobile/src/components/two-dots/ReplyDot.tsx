import React, { useRef, useEffect, useState, useCallback } from 'react';
import { View, TouchableOpacity, Animated, StyleSheet } from 'react-native';
import { Mic, Square, Play, Pause, X, Send } from 'lucide-react-native';
import { useAudioRecorder } from '../../hooks/useAudioRecorder';
import { useAudioPlayback } from '../../hooks/useAudioPlayback';
import AudioWaveform from '../AudioWaveform';
import { colors } from '../../theme';
import { formatDuration } from '../../lib/format';

type ReplyPhase = 'idle' | 'recording' | 'review';

interface ReplyDotProps {
    size: number;
    /** Called with the recording URI when user accepts */
    onAccept: (uri: string) => void;
}

/**
 * ReplyDot — Recording flow adapted for the circular dot container.
 *
 * Three phases matching the web ReplyDot:
 *   idle      — Mic icon centered, tap to record
 *   recording — Waveform + stop button with pulse animation
 *   review    — Play / Discard / Send buttons
 *
 * Uses the shared `useAudioRecorder` hook for expo-av recording.
 */
export function ReplyDot({ size, onAccept }: ReplyDotProps) {
    const recorder = useAudioRecorder();
    const [phase, setPhase] = useState<ReplyPhase>('idle');

    // Playback for review phase
    const { isPlaying, togglePlayback, reset: resetPlayback } = useAudioPlayback(
        phase === 'review' ? recorder.recordingUri : null,
    );

    // Recording pulse animation
    const recordPulse = useRef(new Animated.Value(1)).current;
    const recordGlow = useRef(new Animated.Value(0)).current;
    const recordPulseRef = useRef<Animated.CompositeAnimation | null>(null);

    const iconSize = Math.round(size * 0.28);
    const smallIconSize = Math.round(size * 0.18);
    const smallBtnSize = Math.round(size * 0.28);

    // Pulse animation during recording
    useEffect(() => {
        if (phase === 'recording') {
            const animation = Animated.loop(
                Animated.sequence([
                    Animated.parallel([
                        Animated.timing(recordPulse, {
                            toValue: 1.25,
                            duration: 1000,
                            useNativeDriver: true,
                        }),
                        Animated.timing(recordGlow, {
                            toValue: 0.5,
                            duration: 1000,
                            useNativeDriver: true,
                        }),
                    ]),
                    Animated.parallel([
                        Animated.timing(recordPulse, {
                            toValue: 1,
                            duration: 1000,
                            useNativeDriver: true,
                        }),
                        Animated.timing(recordGlow, {
                            toValue: 0.1,
                            duration: 1000,
                            useNativeDriver: true,
                        }),
                    ]),
                ]),
            );
            recordPulseRef.current = animation;
            animation.start();
        } else {
            recordPulseRef.current?.stop();
            recordPulse.setValue(1);
            recordGlow.setValue(0);
        }

        return () => {
            recordPulseRef.current?.stop();
        };
    }, [phase, recordPulse, recordGlow]);

    const handleStartRecording = useCallback(async () => {
        await recorder.startRecording();
        setPhase('recording');
    }, [recorder]);

    const handleStopRecording = useCallback(async () => {
        await recorder.stopRecording();
        setPhase('review');
    }, [recorder]);

    const handleDiscard = useCallback(() => {
        resetPlayback();
        recorder.clearRecording();
        setPhase('idle');
    }, [recorder, resetPlayback]);

    const handleAccept = useCallback(() => {
        if (!recorder.recordingUri) return;
        resetPlayback();
        onAccept(recorder.recordingUri);
    }, [recorder.recordingUri, onAccept, resetPlayback]);

    // =========================================================================
    // IDLE — Mic icon, tap to record
    // =========================================================================
    if (phase === 'idle') {
        return (
            <TouchableOpacity
                style={[styles.container, { width: size, height: size }]}
                onPress={handleStartRecording}
                activeOpacity={0.7}
                accessibilityLabel="Tap to record a reply"
                accessibilityRole="button"
            >
                <Mic size={iconSize} color={colors.primary} strokeWidth={2.5} />
            </TouchableOpacity>
        );
    }

    // =========================================================================
    // RECORDING — Waveform + Stop button + pulse ring
    // =========================================================================
    if (phase === 'recording') {
        return (
            <View style={[styles.container, { width: size, height: size }]}>
                {/* Pulsing ring behind */}
                <Animated.View
                    style={[
                        styles.pulseRing,
                        {
                            width: size,
                            height: size,
                            borderRadius: size / 2,
                            transform: [{ scale: recordPulse }],
                            opacity: recordGlow,
                        },
                    ]}
                />

                {/* Waveform visualization (compact) */}
                <View style={styles.waveformContainer}>
                    <AudioWaveform
                        metering={recorder.metering}
                        isRecording={recorder.isRecording}
                    />
                </View>

                {/* Stop button */}
                <TouchableOpacity
                    style={[styles.stopButton, { width: smallBtnSize, height: smallBtnSize, borderRadius: smallBtnSize / 2 }]}
                    onPress={handleStopRecording}
                    activeOpacity={0.7}
                    accessibilityLabel="Stop recording"
                >
                    <Square
                        size={smallIconSize}
                        color={colors.white}
                        fill={colors.white}
                    />
                </TouchableOpacity>
            </View>
        );
    }

    // =========================================================================
    // REVIEW — Play / Discard / Send
    // =========================================================================
    return (
        <View style={[styles.container, { width: size, height: size }]}>
            <View style={styles.reviewRow}>
                {/* Discard */}
                <TouchableOpacity
                    style={[styles.reviewBtn, styles.discardBtn, { width: smallBtnSize, height: smallBtnSize, borderRadius: smallBtnSize / 2 }]}
                    onPress={handleDiscard}
                    activeOpacity={0.7}
                    accessibilityLabel="Discard recording"
                >
                    <X size={smallIconSize} color={colors.mutedForeground} />
                </TouchableOpacity>

                {/* Play/Pause */}
                <TouchableOpacity
                    style={[styles.reviewBtn, styles.playBtn, { width: smallBtnSize + 8, height: smallBtnSize + 8, borderRadius: (smallBtnSize + 8) / 2 }]}
                    onPress={togglePlayback}
                    activeOpacity={0.7}
                    accessibilityLabel={isPlaying ? 'Pause' : 'Play recording'}
                >
                    {isPlaying ? (
                        <Pause size={smallIconSize} color={colors.foreground} />
                    ) : (
                        <Play size={smallIconSize} color={colors.foreground} style={{ marginLeft: 2 }} />
                    )}
                </TouchableOpacity>

                {/* Send */}
                <TouchableOpacity
                    style={[styles.reviewBtn, styles.sendBtn, { width: smallBtnSize, height: smallBtnSize, borderRadius: smallBtnSize / 2 }]}
                    onPress={handleAccept}
                    activeOpacity={0.7}
                    accessibilityLabel="Send recording"
                >
                    <Send size={smallIconSize} color={colors.white} />
                </TouchableOpacity>
            </View>

            {/* Duration label */}
            <Animated.Text style={styles.durationLabel}>
                {formatDuration(recorder.duration)}
            </Animated.Text>
        </View>
    );
}

const styles = StyleSheet.create({
    container: {
        justifyContent: 'center',
        alignItems: 'center',
    },
    pulseRing: {
        position: 'absolute',
        backgroundColor: colors.primary,
    },
    waveformContainer: {
        position: 'absolute',
        top: '20%',
        left: '10%',
        right: '10%',
    },
    stopButton: {
        backgroundColor: colors.primary,
        justifyContent: 'center',
        alignItems: 'center',
        elevation: 4,
        shadowColor: colors.shadow,
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.2,
        shadowRadius: 4,
    },
    reviewRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
    },
    reviewBtn: {
        justifyContent: 'center',
        alignItems: 'center',
    },
    discardBtn: {
        backgroundColor: colors.secondary,
        borderWidth: 1,
        borderColor: colors.border,
    },
    playBtn: {
        backgroundColor: colors.secondary,
        borderWidth: 2,
        borderColor: colors.border,
        elevation: 2,
        shadowColor: colors.shadow,
        shadowOffset: { width: 0, height: 1 },
        shadowOpacity: 0.1,
        shadowRadius: 2,
    },
    sendBtn: {
        backgroundColor: colors.primary,
        elevation: 4,
        shadowColor: colors.shadow,
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.2,
        shadowRadius: 4,
    },
    durationLabel: {
        marginTop: 8,
        fontSize: 12,
        fontWeight: '600',
        color: colors.mutedForeground,
        fontVariant: ['tabular-nums'],
    },
});
