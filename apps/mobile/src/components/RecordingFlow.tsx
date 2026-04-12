import { useRef, useEffect, useCallback, useState } from 'react';
import { View, Text, TouchableOpacity, Animated, StyleSheet } from 'react-native';
import { Mic, Square, Play, Pause, X, Send } from 'lucide-react-native';
import { useAudioRecorder } from '../hooks/useAudioRecorder';
import { useAudioPlayback } from '../hooks/useAudioPlayback';
import AudioWaveform from './AudioWaveform';
import { colors, radius, fonts, spacing } from '../theme';
import { formatDuration } from '../lib/format';

type RecordingPhase = 'idle' | 'recording' | 'review';

interface RecordingFlowProps {
    /** Called with the recording URI when user accepts the recording */
    onAccept: (uri: string) => void;
    /** Called when user cancels from idle state (optional) */
    onCancel?: () => void;
    /** Compact mode — smaller buttons, for inline use in modals */
    compact?: boolean;
}


/**
 * RecordingFlow — Simplified three-phase recording component.
 *
 * Matches the web app's ReplyDot flow:
 *   idle (mic) → recording (waveform + stop) → review (play/discard/send)
 *
 * Uses the shared `useAudioRecorder` hook for expo-av recording
 * and the existing `AudioWaveform` for metering visualization.
 */
export default function RecordingFlow({ onAccept, onCancel, compact = false }: RecordingFlowProps) {
    const recorder = useAudioRecorder();
    const [phase, setPhase] = useState<RecordingPhase>('idle');

    // Playback for review phase
    const { isPlaying, togglePlayback, reset: resetPlayback } = useAudioPlayback(
        phase === 'review' ? recorder.recordingUri : null,
    );

    // Pulse animation for idle mic button
    const pulseAnim = useRef(new Animated.Value(1)).current;
    const pulseOpacity = useRef(new Animated.Value(0)).current;
    const pulseRef = useRef<Animated.CompositeAnimation | null>(null);

    // Recording pulse animation
    const recordPulse = useRef(new Animated.Value(1)).current;
    const recordGlow = useRef(new Animated.Value(0)).current;
    const recordPulseRef = useRef<Animated.CompositeAnimation | null>(null);

    // Start recording pulse when phase is 'recording'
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

    const btnSize = compact ? 56 : 72;
    const iconSize = compact ? 24 : 28;
    const smallBtnSize = compact ? 44 : 52;
    const smallIconSize = compact ? 18 : 22;

    // =========================================================================
    // IDLE — Mic button
    // =========================================================================
    if (phase === 'idle') {
        return (
            <View style={styles.container}>
                <View style={[styles.buttonContainer, { width: btnSize + 20, height: btnSize + 20 }]}>
                    <TouchableOpacity
                        style={[styles.primaryButton, { width: btnSize, height: btnSize, borderRadius: btnSize / 2 }]}
                        onPress={handleStartRecording}
                        activeOpacity={0.7}
                    >
                        <Mic size={iconSize} color={colors.white} strokeWidth={2.5} />
                    </TouchableOpacity>
                </View>
                <Text style={styles.hint}>Tap to record</Text>
            </View>
        );
    }

    // =========================================================================
    // RECORDING — Waveform + Stop button + duration
    // =========================================================================
    if (phase === 'recording') {
        return (
            <View style={styles.container}>
                <AudioWaveform metering={recorder.metering} isRecording={recorder.isRecording} />

                <View style={[styles.buttonContainer, { width: btnSize + 20, height: btnSize + 20, marginTop: 12 }]}>
                    {/* Pulsing ring */}
                    <Animated.View
                        style={[
                            styles.pulseRing,
                            {
                                width: btnSize + 20,
                                height: btnSize + 20,
                                borderRadius: (btnSize + 20) / 2,
                                transform: [{ scale: recordPulse }],
                                opacity: recordGlow,
                            },
                        ]}
                    />
                    <TouchableOpacity
                        style={[styles.stopButton, { width: btnSize, height: btnSize, borderRadius: btnSize / 2 }]}
                        onPress={handleStopRecording}
                        activeOpacity={0.7}
                    >
                        <Square size={iconSize - 4} color={colors.white} fill={colors.white} />
                    </TouchableOpacity>
                </View>

                <Text style={styles.duration}>
                    {formatDuration(recorder.duration)}
                </Text>
            </View>
        );
    }

    // =========================================================================
    // REVIEW — Play / Discard / Accept
    // =========================================================================
    return (
        <View style={styles.container}>
            <Text style={styles.reviewLabel}>
                {formatDuration(recorder.duration)} recorded
            </Text>

            <View style={styles.reviewButtons}>
                {/* Discard (X) */}
                <TouchableOpacity
                    style={[styles.reviewBtn, styles.discardBtn, { width: smallBtnSize, height: smallBtnSize, borderRadius: smallBtnSize / 2 }]}
                    onPress={handleDiscard}
                    activeOpacity={0.7}
                >
                    <X size={smallIconSize} color={colors.mutedForeground} />
                </TouchableOpacity>

                {/* Play/Pause preview */}
                <TouchableOpacity
                    style={[styles.reviewBtn, styles.playBtn, { width: btnSize, height: btnSize, borderRadius: btnSize / 2 }]}
                    onPress={togglePlayback}
                    activeOpacity={0.7}
                >
                    {isPlaying ? (
                        <Pause size={iconSize} color={colors.foreground} />
                    ) : (
                        <Play size={iconSize} color={colors.foreground} style={{ marginLeft: 3 }} />
                    )}
                </TouchableOpacity>

                {/* Accept / Send */}
                <TouchableOpacity
                    style={[styles.reviewBtn, styles.acceptBtn, { width: smallBtnSize, height: smallBtnSize, borderRadius: smallBtnSize / 2 }]}
                    onPress={handleAccept}
                    activeOpacity={0.7}
                >
                    <Send size={smallIconSize} color={colors.white} />
                </TouchableOpacity>
            </View>
        </View>
    );
}

const styles = StyleSheet.create({
    container: {
        alignItems: 'center',
        paddingVertical: spacing.md,
    },
    buttonContainer: {
        justifyContent: 'center',
        alignItems: 'center',
    },
    primaryButton: {
        backgroundColor: colors.primary,
        justifyContent: 'center',
        alignItems: 'center',
        elevation: 4,
        shadowColor: colors.shadow,
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.2,
        shadowRadius: 4,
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
    pulseRing: {
        position: 'absolute',
        backgroundColor: colors.primary,
    },
    hint: {
        marginTop: 12,
        fontSize: fonts.sm,
        color: colors.mutedForeground,
    },
    duration: {
        marginTop: 8,
        fontSize: fonts.md,
        fontWeight: '600',
        color: colors.primary,
        fontVariant: ['tabular-nums'],
    },

    // Review phase
    reviewLabel: {
        fontSize: fonts.sm,
        color: colors.mutedForeground,
        marginBottom: spacing.md,
    },
    reviewButtons: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.lg,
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
    acceptBtn: {
        backgroundColor: colors.primary,
        elevation: 4,
        shadowColor: colors.shadow,
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.2,
        shadowRadius: 4,
    },
});
