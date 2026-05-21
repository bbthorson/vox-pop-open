'use client';

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Mic, Square, Send, X, Loader2, Play, Pause } from 'lucide-react';
import { useAudioRecorder } from '@/hooks/use-audio-recorder';
import { useContainerSize } from '@/hooks/use-container-size';
import { RadialBlob } from '@/components/audio/RadialBlob';
import { uploadAudio, getReplyStoragePath } from '@/lib/storage-client';
import { useAuth } from '@/components/auth/FirebaseAuthProvider';
import { useTwoDotsAuth } from './TwoDotsAuthContext';
import { APP_CONFIG } from '@/config/app';

type ReplyPhase = 'idle' | 'recording' | 'review' | 'authenticating' | 'sending' | 'success';

interface ReplyDotProps {
    promptId: string;
    hostName?: string;
    /** Whether this is running inside an off-site embed */
    isEmbed?: boolean;
    /**
     * Creator handle — required in embed mode so we can redirect the
     * top frame to the prompt page after the pending upload lands.
     */
    creatorHandle?: string;
}

/**
 * ReplyDot — Recording interface designed for the circular dot container.
 *
 * Simplified flow:
 * - idle: Mic icon centered
 * - recording: RadialBlob pulses around dot, single stop button centered
 * - review: Three buttons — play preview, discard (X), accept (✓)
 * - authenticating: Auth gate shown in connection area (via context)
 * - sending: Loading spinner
 * - success: Check mark with "send another" link
 *
 * The RadialBlob visualizer extends beyond the dot edge during recording,
 * creating an organic, pulsating aura effect.
 */
export function ReplyDot({
    promptId,
    hostName = 'the creator',
    isEmbed = false,
    creatorHandle,
}: ReplyDotProps) {
    const [phase, setPhase] = useState<ReplyPhase>('idle');
    const [audioBlob, setAudioBlob] = useState<Blob | null>(null);
    const [audioUrl, setAudioUrl] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [isPlayingBack, setIsPlayingBack] = useState(false);
    const audioPlaybackRef = useRef<HTMLAudioElement | null>(null);
    const { containerRef, size: dotSize } = useContainerSize();

    const { user, authService, authenticatedApi } = useAuth();
    const { requestAuth, dismissAuth, setMergeState, mergeState } = useTwoDotsAuth();
    const didAuthThisSession = useRef(false);

    // Cleanup audio URL and playback on unmount
    useEffect(() => {
        return () => {
            if (audioUrl) URL.revokeObjectURL(audioUrl);
            if (audioPlaybackRef.current) {
                audioPlaybackRef.current.pause();
                audioPlaybackRef.current = null;
            }
        };
    }, [audioUrl]);

    const handleRecordingComplete = (blob: Blob) => {
        setAudioBlob(blob);
        setAudioUrl(URL.createObjectURL(blob));
        setPhase('review');
    };

    const { startRecording, stopRecording, isRecording, analyserNode } = useAudioRecorder({
        onRecordingComplete: handleRecordingComplete,
    });

    const needsAuth = useCallback((): boolean => {
        // Embed never auths in the iframe — it uploads anonymously and
        // hands off to the prompt page on voxpop.com where OTP happens.
        if (isEmbed) return false;
        return !user || !user.phoneNumber;
    }, [user, isEmbed]);

    const handleTapToRecord = () => {
        startRecording();
        setPhase('recording');
    };

    const handleStop = () => {
        stopRecording();
    };

    const handleDiscard = () => {
        setAudioBlob(null);
        if (audioUrl) URL.revokeObjectURL(audioUrl);
        setAudioUrl(null);
        setPhase('idle');
        setError(null);
        setIsPlayingBack(false);
        if (audioPlaybackRef.current) {
            audioPlaybackRef.current.pause();
            audioPlaybackRef.current = null;
        }
        dismissAuth();
    };

    const handlePlayback = () => {
        if (!audioUrl) return;

        if (isPlayingBack && audioPlaybackRef.current) {
            audioPlaybackRef.current.pause();
            setIsPlayingBack(false);
            return;
        }

        if (!audioPlaybackRef.current) {
            audioPlaybackRef.current = new Audio(audioUrl);
            audioPlaybackRef.current.onended = () => setIsPlayingBack(false);
        }

        audioPlaybackRef.current.play().catch(console.error);
        setIsPlayingBack(true);
    };

    // ─── Embed path: anonymous upload + top-frame redirect ──────────────────
    //
    // Record → accept → POST to /audio/upload-pending (anonymous, rate-limited)
    // → top frame navigates to voxpop.com/@handle/promptId?pending=xxx, where
    // OTP + reply submission happen on our origin. No popup, no postMessage,
    // no cross-origin auth state.
    const submitPendingEmbed = useCallback(async () => {
        if (!audioBlob) return;
        if (!creatorHandle) {
            setError('Cannot continue from this embed — missing creator handle.');
            setPhase('review');
            return;
        }

        setPhase('sending');
        setError(null);

        try {
            const formData = new FormData();
            formData.append('file', audioBlob, 'reply.webm');
            formData.append('promptId', promptId);

            const res = await fetch(`${APP_CONFIG.BASE_URL}/api/v1/audio/upload-pending`, {
                method: 'POST',
                body: formData,
            });

            if (!res.ok) {
                const err = await res.json().catch(() => ({}));
                throw new Error(err.message || 'Upload failed');
            }

            // POST /audio/upload-pending returns `{ success: true, data: { pendingId } }`
            // post envelope-Phase-2. Manual unwrap since this uses raw fetch
            // (anonymous + FormData; can't use authenticatedApi).
            const body = (await res.json()) as { success?: boolean; data?: { pendingId?: string } };
            const pendingId = body?.data?.pendingId;
            if (!pendingId) throw new Error('Upload response missing pendingId');
            const target = `${APP_CONFIG.BASE_URL}/@${creatorHandle}/${promptId}?pending=${encodeURIComponent(pendingId)}`;

            // Navigate the top frame. In cross-origin iframes we need a user
            // gesture (which we have — the accept tap). `_top` is honoured by
            // every browser we care about; `allow-top-navigation-by-user-activation`
            // covers sandboxed iframes.
            try {
                window.top!.location.href = target;
            } catch {
                window.open(target, '_top');
            }
        } catch (err: unknown) {
            console.error('Error uploading pending reply:', err);
            setError((err as Error).message || 'Failed to send reply.');
            setPhase('review');
        }
    }, [audioBlob, creatorHandle, promptId]);

    // ─── On-site path: existing direct-upload + authenticated reply ─────────
    const submitReply = useCallback(async () => {
        if (!audioBlob) return;

        // Verify we can get a token before switching to sending phase.
        const token = await authenticatedApi.getToken(true);
        if (!token) {
            setError('Not authenticated. Please sign in and try again.');
            setPhase('review');
            return;
        }

        setPhase('sending');
        setError(null);
        dismissAuth();

        try {
            const currentUser = authService?.currentUser;
            if (!currentUser) throw new Error('Not authenticated');
            const storagePath = getReplyStoragePath(promptId, currentUser.uid);
            const result = await uploadAudio(audioBlob, storagePath);

            await authenticatedApi.postData('/replies', {
                promptId,
                audioUrl: result.url,
                isNew: true,
            });

            setPhase('success');
            setMergeState({ phase: 'merging', isNewUser: didAuthThisSession.current });
        } catch (err: unknown) {
            console.error('Error sending reply:', err);
            setError((err as Error).message || 'Failed to send reply.');
            setPhase('review');
        }
    }, [audioBlob, authService, authenticatedApi, promptId, dismissAuth, setMergeState]);

    // Keep a ref to the latest submitReply so the requestAuth callback
    // always invokes the current version (avoids stale closure).
    const submitReplyRef = useRef(submitReply);
    submitReplyRef.current = submitReply;

    const handleAccept = useCallback(async () => {
        if (!audioBlob) return;

        // Embed: hand off to voxpop.com via the pending-upload flow.
        if (isEmbed) {
            await submitPendingEmbed();
            return;
        }

        if (needsAuth()) {
            setPhase('authenticating');
            didAuthThisSession.current = true;
            requestAuth(
                () => submitReplyRef.current(),
                () => {
                    setPhase('review');
                    dismissAuth();
                },
            );
            return;
        }

        await submitReply();
    }, [audioBlob, isEmbed, submitPendingEmbed, needsAuth, requestAuth, submitReply, dismissAuth]);

    // When merge is reset (user clicked "Send another"), go back to idle
    useEffect(() => {
        if (mergeState === null && phase === 'success') {
            handleDiscard();
        }
    }, [mergeState, phase]); // eslint-disable-line react-hooks/exhaustive-deps

    // Show blob during recording
    const showBlob = phase === 'recording' && isRecording;

    return (
        <div ref={containerRef} className="relative flex items-center justify-center w-full h-full">
            {/* RadialBlob — renders behind content, extends beyond dot */}
            {showBlob && dotSize > 0 && (
                <RadialBlob
                    analyser={analyserNode}
                    dotSize={dotSize}
                    reach={28}
                    active
                />
            )}

            <AnimatePresence mode="wait">

                {/* IDLE — Mic button */}
                {phase === 'idle' && (
                    <motion.button
                        key="idle"
                        onClick={handleTapToRecord}
                        className="w-16 h-16 rounded-full bg-primary text-primary-foreground flex items-center justify-center shadow-lg"
                        initial={{ opacity: 0, scale: 0.9 }}
                        animate={{ opacity: 1, scale: 1 }}
                        exit={{ opacity: 0, scale: 0.9 }}
                        whileHover={{ scale: 1.1 }}
                        whileTap={{ scale: 0.9 }}
                        aria-label="Start recording your reply"
                    >
                        <motion.span
                            animate={{ y: [0, -3, 0] }}
                            transition={{ duration: 2, repeat: Infinity, ease: 'easeInOut' }}
                        >
                            <Mic className="h-7 w-7" />
                        </motion.span>
                    </motion.button>
                )}

                {/* RECORDING — Stop button only (blob handles visualization) */}
                {phase === 'recording' && (
                    <motion.div
                        key="recording"
                        className="flex flex-col items-center gap-2"
                        initial={{ opacity: 0, scale: 0.9 }}
                        animate={{ opacity: 1, scale: 1 }}
                        exit={{ opacity: 0, scale: 0.9 }}
                    >
                        <motion.button
                            onClick={handleStop}
                            className="w-14 h-14 rounded-full bg-primary text-primary-foreground flex items-center justify-center shadow-lg"
                            whileHover={{ scale: 1.05 }}
                            whileTap={{ scale: 0.95 }}
                            aria-label="Stop recording"
                        >
                            <Square className="h-5 w-5 fill-current" />
                        </motion.button>
                        <span className="text-xs text-muted-foreground">Recording...</span>
                    </motion.div>
                )}

                {/* REVIEW — Play, Submit (primary), Discard */}
                {phase === 'review' && (
                    <motion.div
                        key="review"
                        className="flex flex-col items-center gap-3"
                        initial={{ opacity: 0, scale: 0.9 }}
                        animate={{ opacity: 1, scale: 1 }}
                        exit={{ opacity: 0, scale: 0.9 }}
                    >
                        <div className="flex items-center gap-3">
                            {/* Play/pause preview */}
                            <motion.button
                                onClick={handlePlayback}
                                className="w-10 h-10 rounded-full border-2 border-border bg-card flex items-center justify-center"
                                whileHover={{ scale: 1.05 }}
                                whileTap={{ scale: 0.95 }}
                                aria-label={isPlayingBack ? 'Pause preview' : 'Play preview'}
                            >
                                {isPlayingBack ? (
                                    <Pause className="h-4 w-4 text-muted-foreground" />
                                ) : (
                                    <Play className="h-4 w-4 text-muted-foreground ml-0.5" />
                                )}
                            </motion.button>

                            {/* Accept — primary action, centered */}
                            <motion.button
                                onClick={handleAccept}
                                className="w-14 h-14 rounded-full bg-primary text-primary-foreground flex items-center justify-center shadow-lg"
                                whileHover={{ scale: 1.05 }}
                                whileTap={{ scale: 0.95 }}
                                aria-label={`Send reply to ${hostName}`}
                            >
                                <Send className="h-6 w-6" />
                            </motion.button>

                            {/* Discard (X) */}
                            <motion.button
                                onClick={handleDiscard}
                                className="w-10 h-10 rounded-full border-2 border-border bg-card flex items-center justify-center"
                                whileHover={{ scale: 1.05 }}
                                whileTap={{ scale: 0.95 }}
                                aria-label="Discard recording"
                            >
                                <X className="h-4 w-4 text-muted-foreground" />
                            </motion.button>
                        </div>

                        {error && (
                            <p className="text-xs text-destructive text-center max-w-[180px]">
                                {error}
                            </p>
                        )}
                    </motion.div>
                )}

                {/* AUTHENTICATING — Compact indicator */}
                {phase === 'authenticating' && (
                    <motion.div
                        key="authenticating"
                        className="flex flex-col items-center gap-2"
                        initial={{ opacity: 0, scale: 0.9 }}
                        animate={{ opacity: 1, scale: 1 }}
                        exit={{ opacity: 0, scale: 0.9 }}
                    >
                        <div className="w-12 h-12 rounded-full border-2 border-primary/30 flex items-center justify-center">
                            <Mic className="h-5 w-5 text-primary/60" />
                        </div>
                        <span className="text-xs text-muted-foreground">Recording saved</span>
                    </motion.div>
                )}

                {/* SENDING — Spinner */}
                {phase === 'sending' && (
                    <motion.div
                        key="sending"
                        className="flex flex-col items-center gap-3"
                        initial={{ opacity: 0, scale: 0.9 }}
                        animate={{ opacity: 1, scale: 1 }}
                        exit={{ opacity: 0, scale: 0.9 }}
                    >
                        <Loader2 className="h-10 w-10 text-primary animate-spin" />
                        <span className="text-xs text-muted-foreground">Sending...</span>
                    </motion.div>
                )}

                {/* SUCCESS — Empty placeholder (PublicPrompt shows merged dot animation) */}
                {phase === 'success' && (
                    <motion.div
                        key="success"
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 0 }}
                    />
                )}

            </AnimatePresence>
        </div>
    );
}
