import { useState, useEffect, useRef, useCallback } from 'react';
import { Audio, AVPlaybackStatus } from 'expo-av';

interface UseAudioPlaybackOptions {
    /** Called when playback finishes naturally (didJustFinish) */
    onPlaybackComplete?: () => void;
}

interface UseAudioPlaybackReturn {
    isPlaying: boolean;
    /** Playback progress from 0 to 1 */
    progress: number;
    /** Current position in milliseconds */
    positionMs: number;
    /** Total duration in milliseconds */
    durationMs: number;
    /** Toggle play/pause. Lazy-loads the sound on first play. */
    togglePlayback: () => Promise<void>;
    /** Replay from the beginning */
    replay: () => Promise<void>;
    /** Seek to a specific position in milliseconds */
    seekTo: (positionMs: number) => Promise<void>;
    /** Unload sound and reset all state. Call when discarding/accepting a recording. */
    reset: () => void;
}

/**
 * Shared hook for audio playback using expo-av.
 *
 * Handles lazy loading on first play, play/pause toggle, progress tracking,
 * replay from start, cleanup on unmount, and cleanup on URI change.
 */
export function useAudioPlayback(
    uri: string | null,
    options?: UseAudioPlaybackOptions,
): UseAudioPlaybackReturn {
    const soundRef = useRef<Audio.Sound | null>(null);
    const [isPlaying, setIsPlaying] = useState(false);
    const [positionMs, setPositionMs] = useState(0);
    const [durationMs, setDurationMs] = useState(0);

    const onPlaybackComplete = options?.onPlaybackComplete;

    const onPlaybackStatusUpdate = useCallback(
        (status: AVPlaybackStatus) => {
            if (!status.isLoaded) return;

            setPositionMs(status.positionMillis);
            if (status.durationMillis) {
                setDurationMs(status.durationMillis);
            }
            setIsPlaying(status.isPlaying);

            if (status.didJustFinish) {
                setIsPlaying(false);
                setPositionMs(0);
                onPlaybackComplete?.();
            }
        },
        [onPlaybackComplete],
    );

    // Cleanup on unmount
    useEffect(() => {
        return () => {
            soundRef.current?.unloadAsync();
        };
    }, []);

    // Reset when URI changes
    useEffect(() => {
        soundRef.current?.unloadAsync();
        soundRef.current = null;
        setIsPlaying(false);
        setPositionMs(0);
        setDurationMs(0);
    }, [uri]);

    const loadAndPlay = useCallback(async () => {
        if (!uri) return;
        try {
            if (!soundRef.current) {
                await Audio.setAudioModeAsync({ playsInSilentModeIOS: true });
                const { sound } = await Audio.Sound.createAsync(
                    { uri },
                    { shouldPlay: true },
                    onPlaybackStatusUpdate,
                );
                soundRef.current = sound;
            } else {
                await soundRef.current.playAsync();
            }
        } catch (err) {
            console.error('useAudioPlayback: failed to play', err);
        }
    }, [uri, onPlaybackStatusUpdate]);

    const togglePlayback = useCallback(async () => {
        if (isPlaying) {
            await soundRef.current?.pauseAsync();
        } else {
            await loadAndPlay();
        }
    }, [isPlaying, loadAndPlay]);

    const replay = useCallback(async () => {
        if (!uri) return;
        try {
            if (soundRef.current) {
                await soundRef.current.replayAsync();
                setIsPlaying(true);
            } else {
                await loadAndPlay();
            }
        } catch (err) {
            console.error('useAudioPlayback: replay failed', err);
        }
    }, [uri, loadAndPlay]);

    const seekTo = useCallback(async (ms: number) => {
        if (!soundRef.current) {
            await loadAndPlay();
        }
        try {
            await soundRef.current?.setPositionAsync(ms);
        } catch (err) {
            console.error('useAudioPlayback: seek failed', err);
        }
    }, [loadAndPlay]);

    const reset = useCallback(() => {
        soundRef.current?.unloadAsync();
        soundRef.current = null;
        setIsPlaying(false);
        setPositionMs(0);
        setDurationMs(0);
    }, []);

    const progress = durationMs > 0 ? positionMs / durationMs : 0;

    return {
        isPlaying,
        progress,
        positionMs,
        durationMs,
        togglePlayback,
        replay,
        seekTo,
        reset,
    };
}
