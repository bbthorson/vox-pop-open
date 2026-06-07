'use client';

import React, { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion';
import { Mic, Square, Play, Pause, RotateCcw } from 'lucide-react';
import { useAudioRecorder, useContainerSize, HairlineRipple } from '@vox-pop/embed-ui';
import {
    phaseTransition,
    micBreathing,
    buttonScalePrimary,
    buttonScaleSecondary,
} from '@/lib/motion-presets';

export type RecordPhase = 'idle' | 'recording' | 'review';

interface RecordingContentProps {
    /** Called with the recorded blob when recording completes */
    onRecordingComplete: (blob: Blob) => void;
    /** Called when the user discards the recording */
    onDiscard: () => void;
    /** Whether a recording already exists (shows review state) */
    hasRecording: boolean;
    /** Audio blob for playback preview */
    audioBlob?: Blob | null;
    /** Called when recording starts/stops */
    onRecordingStatusChange?: (isRecording: boolean) => void;
    /** Called with permission error message */
    onPermissionError?: (error: string) => void;
    /** Called when the phase changes (for rendering status text outside the dot) */
    onPhaseChange?: (phase: RecordPhase) => void;
    /** Called with elapsed recording seconds (for rendering timer outside the dot) */
    onRecordingSecondsChange?: (seconds: number) => void;
}

/**
 * RecordingContent — Recording UI designed to fill a Dot container.
 *
 * Renders idle/recording/review phases with HairlineRipple visualization.
 * Does NOT render its own circle — expects to be placed inside a `<Dot>`.
 *
 * Follows the same pattern as ListenDot and ReplyDot: uses useContainerSize
 * on a w-full h-full wrapper to measure the parent dot for HairlineRipple sizing.
 */
export function RecordingContent({
    onRecordingComplete,
    onDiscard,
    hasRecording,
    audioBlob,
    onRecordingStatusChange,
    onPermissionError,
    onPhaseChange,
    onRecordingSecondsChange,
}: RecordingContentProps) {
    const [phase, setPhase] = useState<RecordPhase>(hasRecording ? 'review' : 'idle');
    const [isPlayingBack, setIsPlayingBack] = useState(false);
    const audioPlaybackRef = useRef<HTMLAudioElement | null>(null);
    const audioUrlRef = useRef<string | null>(null);
    const { containerRef, size: dotSize } = useContainerSize();
    const reducedMotion = useReducedMotion() ?? false;

    const recordingStartRef = useRef<number>(0);

    // Emit the initial phase once on mount. `phase` is seeded from
    // `hasRecording` via useState, which does NOT fire onPhaseChange — so a
    // restored draft (mounts straight into 'review') would otherwise leave the
    // parent's recordPhase stuck at the 'idle' default, hiding the detail form.
    useEffect(() => {
        onPhaseChange?.(phase);
        // Mount-only: seed the parent with our starting phase.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Sync phase with external hasRecording state
    useEffect(() => {
        if (hasRecording && phase === 'idle') updatePhase('review');
        if (!hasRecording && phase === 'review') updatePhase('idle');
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [hasRecording]);

    function updatePhase(next: RecordPhase) {
        setPhase(next);
        onPhaseChange?.(next);
    }

    const { startRecording, stopRecording, isRecording, analyserNode } = useAudioRecorder({
        onRecordingComplete: (blob) => {
            onRecordingComplete(blob);
            updatePhase('review');
        },
        onError: (err) => onPermissionError?.(err),
    });

    // Recording timer
    useEffect(() => {
        if (!isRecording) {
            onRecordingSecondsChange?.(0);
            return;
        }
        recordingStartRef.current = Date.now();
        const interval = setInterval(() => {
            const secs = Math.floor((Date.now() - recordingStartRef.current) / 1000);
            onRecordingSecondsChange?.(secs);
        }, 200);
        return () => clearInterval(interval);
    }, [isRecording, onRecordingSecondsChange]);

    useEffect(() => {
        onRecordingStatusChange?.(isRecording);
    }, [isRecording, onRecordingStatusChange]);

    // Cleanup audio playback
    useEffect(() => {
        return () => {
            if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
            if (audioPlaybackRef.current) {
                audioPlaybackRef.current.pause();
                audioPlaybackRef.current = null;
            }
        };
    }, []);

    // Update playback URL when audioBlob changes
    useEffect(() => {
        if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
        if (audioBlob) {
            audioUrlRef.current = URL.createObjectURL(audioBlob);
        } else {
            audioUrlRef.current = null;
        }
        if (audioPlaybackRef.current) {
            audioPlaybackRef.current.pause();
            audioPlaybackRef.current = null;
        }
        setIsPlayingBack(false);
    }, [audioBlob]);

    const handleTapToRecord = () => {
        startRecording();
        updatePhase('recording');
    };

    const handleStop = () => {
        stopRecording();
    };

    const handleDiscard = () => {
        setIsPlayingBack(false);
        if (audioPlaybackRef.current) {
            audioPlaybackRef.current.pause();
            audioPlaybackRef.current = null;
        }
        updatePhase('idle');
        onDiscard();
    };

    const handlePlayback = () => {
        if (!audioUrlRef.current) return;

        if (isPlayingBack && audioPlaybackRef.current) {
            audioPlaybackRef.current.pause();
            setIsPlayingBack(false);
            return;
        }

        if (!audioPlaybackRef.current) {
            audioPlaybackRef.current = new Audio(audioUrlRef.current);
            audioPlaybackRef.current.onended = () => setIsPlayingBack(false);
        }

        audioPlaybackRef.current.play().catch(console.error);
        setIsPlayingBack(true);
    };

    const showBlob = phase === 'recording' && isRecording;

    return (
        <div ref={containerRef} className="relative flex items-center justify-center w-full h-full">
            {/* HairlineRipple — renders behind content, extends beyond dot */}
            {showBlob && dotSize > 0 && (
                <HairlineRipple
                    analyser={analyserNode}
                    dotSize={dotSize}
                    reach={28}
                    active
                    reducedMotion={reducedMotion}
                />
            )}

            <AnimatePresence mode="wait">
                {/* IDLE — Mic button.
                    Sizing is unified with the canonical ReplyDot
                    (packages/embed-ui): the central control is w-20 h-20 (80px)
                    across idle/recording/review so it never grows-then-shrinks
                    as the phase changes. The "more space" of this focused
                    single-purpose surface is now carried by the surrounding
                    DotMark container (it scales up while idle/recording, see
                    CreatePromptForm) plus the HairlineRipple + breathing-glow,
                    not by an outsized button. */}
                {phase === 'idle' && (
                    <motion.button
                        key="idle"
                        type="button"
                        onClick={handleTapToRecord}
                        className="w-20 h-20 rounded-full bg-primary text-primary-foreground flex items-center justify-center shadow-lg"
                        {...phaseTransition}
                        {...buttonScalePrimary}
                        aria-label="Start recording"
                        data-testid="record-audio-button"
                    >
                        <motion.span {...micBreathing}>
                            <Mic className="h-9 w-9" />
                        </motion.span>
                    </motion.button>
                )}

                {/* RECORDING — Stop button */}
                {phase === 'recording' && (
                    <motion.div
                        key="recording"
                        className="flex flex-col items-center gap-2"
                        {...phaseTransition}
                    >
                        <motion.button
                            type="button"
                            onClick={handleStop}
                            className="w-20 h-20 rounded-full bg-primary text-primary-foreground flex items-center justify-center shadow-lg"
                            {...buttonScaleSecondary}
                            aria-label="Stop recording"
                        >
                            <Square className="h-7 w-7 fill-current" />
                        </motion.button>
                    </motion.div>
                )}

                {/* REVIEW — Play + Re-record */}
                {phase === 'review' && (
                    <motion.div
                        key="review"
                        className="flex items-center gap-4"
                        {...phaseTransition}
                    >
                        {/* Play/pause preview — kept as the 80px PRIMARY here, a
                            deliberate divergence from ReplyDot's review phase
                            (where Play is a 48px secondary and Send is primary).
                            This surface has no in-dot Send — publishing happens
                            via the form's Publish button — so Play is the only
                            meaningful in-dot action and earns the primary slot.
                            Different action sets, not drift. */}
                        <motion.button
                            type="button"
                            onClick={handlePlayback}
                            className="w-20 h-20 rounded-full bg-primary text-primary-foreground flex items-center justify-center shadow-lg"
                            {...buttonScaleSecondary}
                            aria-label={isPlayingBack ? 'Pause preview' : 'Play preview'}
                        >
                            {isPlayingBack ? (
                                <Pause className="h-8 w-8" />
                            ) : (
                                /* `ml-1` — Play triangle's visual centroid
                                   offset is ~icon/6, so a 32px Play needs
                                   ~5.3px of compensating left margin to look
                                   centered. */
                                <Play className="h-8 w-8 ml-1" />
                            )}
                        </motion.button>

                        {/* Re-record — secondary, w-12 h-12 (matches ReplyDot secondaries) */}
                        <motion.button
                            type="button"
                            onClick={handleDiscard}
                            className="w-12 h-12 rounded-full border-2 border-border bg-card flex items-center justify-center"
                            {...buttonScaleSecondary}
                            aria-label="Re-record"
                        >
                            <RotateCcw className="h-5 w-5 text-muted-foreground" />
                        </motion.button>
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    );
}
