import { Mic, MicOff, RotateCcw, Square } from 'lucide-react-native';
import React from 'react';
import { Linking } from 'react-native';
import { AudioPlayer } from '@/components/AudioPlayer';
import { DOT_COMPACT_SIZE } from '@/lib/dot-geometry';
import { Button } from '@/components/Button';
import { RecordingWaveform } from '@/components/RecordingWaveform';
import { useThemeColors } from '@/hooks/use-theme-colors';
import { MAX_RECORDING_MS, type UseAudioRecorderResult } from '@/hooks/use-audio-recorder';
import { formatDuration } from '@/lib/format';
import { Pressable, Text, View } from '@/tw';

export interface RecordingPanelProps {
    recorder: UseAudioRecorderResult;
    /** Disables the controls while a publish is in flight. */
    disabled?: boolean;
    /** Called when the user asks to throw the take away and start over. */
    onDiscard: () => void;
}

/**
 * Capture and review, in one panel.
 *
 * Three states, one at a time:
 *
 *   - **idle** — a big microphone target and a line saying what will happen.
 *     The microphone permission is NOT requested until this is tapped; see the
 *     comment on `useAudioRecorder`.
 *   - **recording** — the live level meter, an elapsed clock, and a stop button.
 *   - **review** — playback of the take, plus discard / re-record.
 *
 * The dot-first shape is deliberately the same as the web create-prompt flow
 * (`RecordingContent`), minus its animation machinery: framer-motion's
 * `CaptureSweep`/`HairlineRipple` are DOM-only, and a ring pulsing behind a
 * button is not what makes the flow work.
 */
export function RecordingPanel({ recorder, disabled = false, onDiscard }: RecordingPanelProps) {
    const colors = useThemeColors();
    const { isRecording, recording, levels, durationMs, permission, error } = recorder;

    const inReview = recording != null && !isRecording;
    const remainingMs = Math.max(0, MAX_RECORDING_MS - durationMs);
    // Only worth showing near the end — a countdown from ten minutes is noise.
    const showRemaining = isRecording && remainingMs <= 60_000;

    // Only when there is nothing to review. A take already on disk stays
    // playable and publishable even if the microphone has since been revoked —
    // the permission is needed to RECORD, not to send what was already recorded.
    if (permission === 'blocked' && !inReview) {
        return (
            <View className="items-center gap-4 rounded-2xl border border-border bg-muted/40 p-6">
                <View className="h-16 w-16 items-center justify-center rounded-full bg-destructive/10">
                    <MicOff color={colors.destructive} size={28} />
                </View>
                <View className="gap-1">
                    <Text className="text-center text-base font-semibold text-foreground">
                        Microphone access is turned off
                    </Text>
                    <Text className="text-center text-sm text-muted-foreground">
                        Android won&apos;t ask again from inside the app. Turn the microphone on for
                        Vox Pop in system settings, then come back here.
                    </Text>
                </View>
                <Button variant="outline" onPress={() => void Linking.openSettings()}>
                    Open settings
                </Button>
            </View>
        );
    }

    return (
        <View className="items-center gap-6">
            {inReview ? (
                <View className="w-full gap-2">
                    <Text className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                        Your recording
                    </Text>
                    <AudioPlayer
                        url={recording.uri}
                        durationMs={recording.durationMs}
                        size={DOT_COMPACT_SIZE}
                        subject="your recording"
                        testID="prompt-recording-preview"
                    />
                </View>
            ) : (
                <View className="w-full gap-3">
                    <RecordingWaveform
                        levels={levels}
                        isRecording={isRecording}
                        testID="recording-waveform"
                    />
                    <Text
                        // Announced on change, so the elapsed time is the
                        // accessible readout of recording state — the waveform
                        // beside it is hidden from TalkBack for that reason.
                        accessibilityLiveRegion={isRecording ? 'polite' : 'none'}
                        className="text-center text-2xl font-semibold tabular-nums text-foreground"
                    >
                        {formatDuration(durationMs)}
                    </Text>
                    {showRemaining ? (
                        <Text className="text-center text-xs text-warning">
                            {formatDuration(remainingMs)} left — recording stops automatically.
                        </Text>
                    ) : null}
                </View>
            )}

            {error != null ? (
                <Text className="text-center text-sm text-destructive" accessibilityRole="alert">
                    {error}
                </Text>
            ) : null}

            {inReview ? (
                <View className="w-full flex-row gap-3">
                    <Button
                        variant="outline"
                        className="flex-1"
                        disabled={disabled}
                        onPress={onDiscard}
                        icon={<RotateCcw color={colors.foreground} size={18} />}
                        testID="prompt-rerecord"
                    >
                        Record again
                    </Button>
                </View>
            ) : (
                <View className="items-center gap-3">
                    <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={isRecording ? 'Stop recording' : 'Start recording'}
                        accessibilityState={{ disabled }}
                        disabled={disabled}
                        onPress={() =>
                            void (isRecording ? recorder.stopRecording() : recorder.startRecording())
                        }
                        testID="prompt-record-toggle"
                        className={`h-24 w-24 items-center justify-center rounded-full ${
                            isRecording ? 'bg-destructive' : 'bg-primary'
                        } ${disabled ? 'opacity-50' : 'active:opacity-90'}`}
                    >
                        {isRecording ? (
                            <Square
                                color={colors.destructiveForeground}
                                fill={colors.destructiveForeground}
                                size={30}
                            />
                        ) : (
                            <Mic color={colors.primaryForeground} size={34} />
                        )}
                    </Pressable>

                    <Text className="max-w-xs text-center text-sm text-muted-foreground">
                        {isRecording
                            ? 'Speak clearly. Tap to stop.'
                            : permission === 'denied'
                              ? 'Vox Pop needs the microphone to record your prompt. Tap to allow it.'
                              : permission === 'granted'
                                ? 'Tap to record your question.'
                                : // Pre-permission: say what the tap will do, so the
                                  // system dialog arrives with context rather than
                                  // out of nowhere.
                                  'Tap to record. Android will ask for microphone access — Vox Pop uses it only for the prompts and replies you record.'}
                    </Text>
                </View>
            )}
        </View>
    );
}
