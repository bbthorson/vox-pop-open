'use client';

import React, { useState, useEffect, useRef } from 'react';
import { m, AnimatePresence, useReducedMotion } from 'framer-motion';
import { Mic, Square, Play, Pause, Send, ArrowRight, RotateCcw, X } from 'lucide-react';
import { useAudioRecorder } from '@antiphony/capture-kit';
import {
    setAudioSessionType,
    claimPlayback,
    releasePlayback,
    stopActivePlayback,
} from '../utils/audio-session';
import { recorderErrorMessage, recorderInterruptionMessage } from '../recorder-copy';
import { useContainerSize } from '../hooks/use-container-size';
import { HairlineRipple } from './HairlineRipple';
import { CaptureSweep } from './CaptureSweep';
import { DotMark, type DotMarkVariant, type DotMarkTone } from './DotMark';
import {
    phaseTransition,
    micBreathing,
    buttonScalePrimary,
    buttonScaleSecondary,
} from '../motion';

export type RecordPhase = 'idle' | 'recording' | 'review';

/**
 * How much the dot shrinks in `review` to make room for the flank buttons that
 * sit just outside it, and the gap between the shrunken dot's edge and each
 * flank. Kept identical to ReplyDot so the two recorders read the same.
 */
const REVIEW_DOT_SCALE = 0.72;
const REVIEW_FLANK_GAP = 12;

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
    /**
     * Called with a message about a take the recorder ended on its own — the
     * microphone went quiet (screen locked, page left) or disconnected — and
     * with `null` when a new take starts or the take is discarded. Separate
     * from `onPermissionError` because it is not a denial: the take, if any,
     * is still in review, and the consumer should not title it as an error.
     */
    onNotice?: (message: string | null) => void;
    /** Called when the phase changes */
    onPhaseChange?: (phase: RecordPhase) => void;
    /** Called with elapsed recording seconds */
    onRecordingSecondsChange?: (seconds: number) => void;
    /**
     * When provided, adds a primary Accept/Send flank in `review` (right side,
     * mirroring ReplyDot's send). The caller already holds the blob (from
     * onRecordingComplete), so the callback takes no arguments. Without it,
     * `review` shows only the discard flank — used when the accept action lives
     * elsewhere (e.g. a form Publish button).
     */
    onAccept?: () => void;
    /** Aria-label for the accept button. */
    acceptLabel?: string;
    /**
     * Glyph on the accept button. `send` reads as the final step; use `continue`
     * when accepting only advances to a further step (e.g. a publish form), so
     * the button doesn't promise more than it does.
     */
    acceptIcon?: 'send' | 'continue';
    /**
     * What the left flank in `review` says it does. Both throw the take away
     * and return to a ready-to-record dot; they differ in what the user is
     * told. `discard` (an X, "Discard recording") for a surface where dropping
     * the take is the end of it. `rerecord` (a circular arrow, "Discard and
     * record again") where the creator is expected to take another run at the
     * same thing, as on New Prompt, which has no editor: a retake is its edit.
     */
    discardStyle?: 'discard' | 'rerecord';
    /** Size/shape class for the dot (e.g. `w-full h-full`). */
    dotClassName?: string;
    /** Dot color tone. Defaults to the canonical coral. */
    dotTone?: DotMarkTone;
    /**
     * Hard stop for a take, in milliseconds. The kit auto-stops at the limit
     * rather than refusing to continue, so the speaker keeps what they said.
     *
     * **Required, and deliberately not defaulted.** This kit is presentation —
     * it has no idea whether it is capturing a 90-second prompt or a five-minute
     * reply, and a default here would be a fourth answer to a question
     * `@vox-pop/shared/types/audio-limits` exists to answer once. Callers pass
     * `PROMPT_MAX_DURATION_MS` or `REPLY_MAX_DURATION_MS` from there.
     */
    maxDurationMs: number;
}

/**
 * RecordingContent — the prompt-author recorder, structurally identical to
 * `ReplyDot`'s recorder so the two stay visually consistent.
 *
 * It **owns its own `DotMark`** (consumers pass `dotClassName`/`dotTone` rather
 * than wrapping it). That ownership is the whole point: the `review`-phase
 * action buttons (discard / accept) render as absolutely-positioned flanks
 * OUTSIDE the dot's `overflow-hidden` circle, so we never get the cramped
 * "three buttons inside the dot" layout. The dot is a `ring` while empty and
 * fills to `filled` once a recording exists — matching ReplyDot.
 */
export function RecordingContent({
    onRecordingComplete,
    onDiscard,
    hasRecording,
    audioBlob,
    onRecordingStatusChange,
    onPermissionError,
    onNotice,
    onPhaseChange,
    onRecordingSecondsChange,
    onAccept,
    acceptLabel = 'Accept recording',
    acceptIcon = 'send',
    discardStyle = 'discard',
    dotClassName,
    dotTone = 'primary',
    maxDurationMs,
}: RecordingContentProps) {
    const [phase, setPhase] = useState<RecordPhase>(hasRecording ? 'review' : 'idle');
    const [isPlayingBack, setIsPlayingBack] = useState(false);
    const audioPlaybackRef = useRef<HTMLAudioElement | null>(null);
    const audioUrlRef = useRef<string | null>(null);
    const { containerRef, size: dotSize } = useContainerSize();
    const reducedMotion = useReducedMotion() ?? false;


    // Emit the initial phase once on mount so a restored draft (hasRecording=true)
    // seeds the parent's recordPhase without waiting for the next phase change.
    useEffect(() => {
        onPhaseChange?.(phase);
        // Mount-only: deps intentionally empty. brand-ui's ESLint config doesn't
        // enforce react-hooks/exhaustive-deps, so we use a prose note rather than
        // a disable directive (a directive for an unregistered rule errors under
        // flat config). Same convention as ReplyDot.
    }, []);

    useEffect(() => {
        if (hasRecording && phase === 'idle') updatePhase('review');
        if (!hasRecording && phase === 'review') updatePhase('idle');
        // Intentionally keyed on `hasRecording` only — see the mount note above.
    }, [hasRecording]);

    function updatePhase(next: RecordPhase) {
        setPhase(next);
        onPhaseChange?.(next);
    }

    // `analyser: true` opens an AudioContext for the take (opt-in in the kit
    // because it holds the audio hardware awake). `HairlineRipple` reads
    // frequency data off it — that is the dot's audio reactivity.
    const { status, recording, elapsedMs, errorKind, analyser, start, stop, reset } =
        useAudioRecorder({ analyser: true, maxDurationMs });

    const isRecording = status === 'recording';

    /**
     * Record-complete. Gated on the phase for the same reason ReplyDot's is:
     * `status` stays `recorded` until `reset()`, so an ungated effect would
     * re-announce the take (and re-enter `review`) on every later render.
     */
    useEffect(() => {
        if (status !== 'recorded' || phase !== 'recording' || !recording) return;
        setAudioSessionType('playback');
        onRecordingComplete(recording.blob);
        updatePhase('review');
        if (recording.interruption) onNotice?.(recorderInterruptionMessage(recording.interruption));
        // `onRecordingComplete`, `updatePhase` and `onNotice` are excluded deliberately —
        // both are recreated every render by the caller, and including them
        // would re-fire this on each one. Keyed on the state transition, which
        // is the actual event. Same convention as the mount note above.
    }, [status, phase, recording]);

    useEffect(() => {
        if (status !== 'error' || !errorKind) return;
        setAudioSessionType('playback');
        // Cut off before any audio: not a denial, so it is a notice — the
        // consumer titles `onPermissionError` as a refused microphone.
        if (errorKind === 'interrupted') {
            onNotice?.(recorderErrorMessage(errorKind));
            updatePhase('idle');
            return;
        }
        onPermissionError?.(recorderErrorMessage(errorKind));
        // `updatePhase` is recreated every render; excluded for the same
        // reason as in the record-complete effect above.
    }, [status, errorKind, onPermissionError, onNotice]);

    /**
     * The elapsed counter is the kit's now. It ticks one interval for both the
     * counter and its own `maxDurationMs` enforcement, which is strictly better
     * than the parallel `setInterval` this used to run against the same clock —
     * two timers reading one start time is how a cap and a counter disagree.
     */
    useEffect(() => {
        onRecordingSecondsChange?.(isRecording ? Math.floor(elapsedMs / 1000) : 0);
    }, [isRecording, elapsedMs, onRecordingSecondsChange]);

    useEffect(() => {
        onRecordingStatusChange?.(isRecording);
    }, [isRecording, onRecordingStatusChange]);

    const playbackTokenRef = useRef<object | null>(null);

    useEffect(() => {
        return () => {
            releasePlayback(playbackTokenRef.current);
            playbackTokenRef.current = null;
            if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
            if (audioPlaybackRef.current) {
                audioPlaybackRef.current.pause();
                audioPlaybackRef.current = null;
            }
        };
    }, []);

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
        releasePlayback(playbackTokenRef.current);
        playbackTokenRef.current = null;
        setIsPlayingBack(false);
    }, [audioBlob]);

    const handleTapToRecord = () => {
        // `reset()` first so a previous take's `recorded` status cannot satisfy
        // the record-complete effect the instant the phase flips — see
        // ReplyDot's handleTapToRecord for the same note.
        reset();
        // A new take retires the last one's interruption notice.
        onNotice?.(null);
        // Pause any playing audio so it doesn't bleed into the mic.
        stopActivePlayback();
        // Undo ListenDot's `playback` category, which does not permit capture.
        setAudioSessionType('play-and-record');
        start();
        updatePhase('recording');
    };

    const handleStop = () => {
        stop();
    };

    const handleDiscard = () => {
        setIsPlayingBack(false);
        releasePlayback(playbackTokenRef.current);
        playbackTokenRef.current = null;
        if (audioPlaybackRef.current) {
            audioPlaybackRef.current.pause();
            audioPlaybackRef.current = null;
        }
        updatePhase('idle');
        onNotice?.(null);
        onDiscard();
    };

    const handlePlayback = () => {
        if (!audioUrlRef.current) return;

        if (isPlayingBack && audioPlaybackRef.current) {
            audioPlaybackRef.current.pause();
            releasePlayback(playbackTokenRef.current);
            playbackTokenRef.current = null;
            setIsPlayingBack(false);
            return;
        }

        if (!audioPlaybackRef.current) {
            audioPlaybackRef.current = new Audio(audioUrlRef.current);
            audioPlaybackRef.current.onended = () => {
                releasePlayback(playbackTokenRef.current);
                playbackTokenRef.current = null;
                setIsPlayingBack(false);
            };
        }

        playbackTokenRef.current = claimPlayback(() => {
            audioPlaybackRef.current?.pause();
            playbackTokenRef.current = null;
            setIsPlayingBack(false);
        });
        setAudioSessionType('playback');
        audioPlaybackRef.current.play().catch((err) => {
            releasePlayback(playbackTokenRef.current);
            playbackTokenRef.current = null;
            setIsPlayingBack(false);
            console.error(err);
        });
        setIsPlayingBack(true);
    };

    const showBlob = phase === 'recording' && isRecording;
    const isReview = phase === 'review';
    // Fill the dot once something is recorded; ring while empty (ReplyDot parity).
    // Keyed on `isReview` too, not just the `audioBlob` prop: phase flips to
    // 'review' synchronously on record-complete while the blob propagates from
    // the parent on the next render, so reading the prop alone flickers 'ring'
    // for one frame.
    const effectiveDotVariant: DotMarkVariant = audioBlob || isReview ? 'filled' : 'ring';
    // Flank distance from center: half the *shrunken* dot radius + gap. dotSize
    // is the un-scaled measured diameter, so apply the scale here.
    const flankOffset = (dotSize * REVIEW_DOT_SCALE) / 2 + REVIEW_FLANK_GAP;

    return (
        // Cluster: the dot is the only in-flow child, so the box sizes to the dot.
        // Flank buttons are absolutely-positioned siblings, escaping the dot's
        // `overflow-hidden` clip.
        <div className="relative flex items-center justify-center">
            <m.div
                className="relative"
                animate={{ scale: isReview ? REVIEW_DOT_SCALE : 1 }}
                transition={{ type: 'spring', stiffness: 300, damping: 30 }}
            >
                <DotMark variant={effectiveDotVariant} tone={dotTone} className={dotClassName}>
                    <div
                        ref={containerRef}
                        className="relative flex items-center justify-center w-full h-full"
                    >
                        {/* Sweep first: it's the level-independent "still
                            rolling" cue, and must paint under the ripple and
                            the centered control. */}
                        <CaptureSweep active={showBlob} tone={dotTone} reducedMotion={reducedMotion} />

                        {showBlob && dotSize > 0 && (
                            <HairlineRipple
                                analyser={analyser}
                                dotSize={dotSize}
                                reach={28}
                                active
                                reducedMotion={reducedMotion}
                            />
                        )}

                        <AnimatePresence mode="wait">
                            {phase === 'idle' && (
                                <m.button
                                    key="idle"
                                    type="button"
                                    onClick={handleTapToRecord}
                                    className="w-20 h-20 rounded-full bg-primary text-primary-foreground flex items-center justify-center shadow-lg"
                                    {...phaseTransition}
                                    {...buttonScalePrimary}
                                    aria-label="Start recording"
                                    data-testid="record-audio-button"
                                >
                                    <m.span {...micBreathing}>
                                        <Mic className="h-9 w-9" />
                                    </m.span>
                                </m.button>
                            )}

                            {phase === 'recording' && (
                                <m.button
                                    key="recording"
                                    type="button"
                                    onClick={handleStop}
                                    className="w-20 h-20 rounded-full bg-primary text-primary-foreground flex items-center justify-center shadow-lg"
                                    {...phaseTransition}
                                    {...buttonScaleSecondary}
                                    aria-label="Stop recording"
                                >
                                    <Square className="h-7 w-7 fill-current" />
                                </m.button>
                            )}

                            {/* REVIEW — the dot holds ONLY the play-preview control;
                                discard + accept render as flanks outside (below). */}
                            {phase === 'review' && (
                                <m.button
                                    key="review"
                                    type="button"
                                    onClick={handlePlayback}
                                    className="w-16 h-16 rounded-full border-2 border-border bg-card flex items-center justify-center shadow-xs"
                                    {...phaseTransition}
                                    {...buttonScaleSecondary}
                                    aria-label={isPlayingBack ? 'Pause preview' : 'Play preview'}
                                >
                                    {isPlayingBack ? (
                                        <Pause className="h-7 w-7 text-primary" />
                                    ) : (
                                        <Play className="h-7 w-7 text-primary ml-0.5" />
                                    )}
                                </m.button>
                            )}
                        </AnimatePresence>
                    </div>
                </DotMark>
            </m.div>

            {/* REVIEW flanks — discard (X, left) and accept (→, right), positioned
                just outside the shrunken dot so they escape its overflow-hidden
                clip. Opacity-only animation so the inline positioning transform
                isn't clobbered by Framer. */}
            <AnimatePresence>
                {isReview && dotSize > 0 && (
                    <m.button
                        key="discard-flank"
                        type="button"
                        onClick={handleDiscard}
                        className="absolute z-10 w-12 h-12 rounded-full border-2 border-border bg-card flex items-center justify-center shadow-xs"
                        style={{
                            top: '50%',
                            left: `calc(50% - ${flankOffset}px)`,
                            transform: 'translate(-100%, -50%)',
                        }}
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        transition={{ duration: 0.18 }}
                        aria-label={discardStyle === 'rerecord' ? 'Discard and record again' : 'Discard recording'}
                    >
                        {discardStyle === 'rerecord' ? (
                            <RotateCcw className="h-5 w-5 text-muted-foreground" />
                        ) : (
                            <X className="h-5 w-5 text-muted-foreground" />
                        )}
                    </m.button>
                )}

                {isReview && dotSize > 0 && onAccept && (
                    <m.button
                        key="accept-flank"
                        type="button"
                        onClick={onAccept}
                        className="absolute z-10 w-14 h-14 rounded-full bg-primary text-primary-foreground flex items-center justify-center shadow-lg"
                        style={{
                            top: '50%',
                            left: `calc(50% + ${flankOffset}px)`,
                            transform: 'translate(0, -50%)',
                        }}
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        transition={{ duration: 0.18 }}
                        aria-label={acceptLabel}
                    >
                        {acceptIcon === 'continue' ? <ArrowRight className="h-6 w-6" /> : <Send className="h-6 w-6" />}
                    </m.button>
                )}
            </AnimatePresence>
        </div>
    );
}
