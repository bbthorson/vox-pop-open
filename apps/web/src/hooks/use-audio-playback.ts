'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
    setAudioSessionType,
    claimPlayback,
    releasePlayback,
} from '@vox-pop/brand-ui/audio-session';

interface UseAudioPlaybackOptions {
    /** Called when playback of the *current* track fails. Usually a toast. */
    onError?: () => void;
}

/**
 * Single-track audio playback for a list of replies.
 *
 * One `HTMLAudioElement` is reused for the whole list — a fresh element per row
 * would leave a live decoder behind for every reply ever played, and browsers
 * cap those.
 *
 * That sharing is also the reason for the staleness guard. Because the element
 * outlives any single row, an `ended` or `error` event belonging to a row the
 * user already switched away from must not clear the state of the row they
 * switched *to*. The check is kept on a ref rather than in a state updater:
 * these closures outlive the render that created them, and React StrictMode
 * double-invokes updaters, which would fire `onError` twice.
 *
 * Also participates in `@vox-pop/brand-ui/audio-session`'s page-wide playback
 * coordinator so playing a list item pauses any active detail `ListenDot` (or
 * another list/tab player), and vice versa.
 */
export function useAudioPlayback({ onError }: UseAudioPlaybackOptions = {}) {
    const [playingId, setPlayingId] = useState<string | null>(null);
    const audioRef = useRef<HTMLAudioElement | null>(null);
    /** The track whose playback was most recently requested. */
    const requestedIdRef = useRef<string | null>(null);
    const playbackTokenRef = useRef<object | null>(null);

    // Keep `onError` off `toggle`'s dep list so callers don't have to memoize it
    // to keep the handler stable.
    const onErrorRef = useRef(onError);
    useEffect(() => {
        onErrorRef.current = onError;
    }, [onError]);

    // Teardown. Handlers come off FIRST: clearing `src` fires `error`, which
    // would otherwise report a playback failure on the way out. Pausing alone
    // leaves the request buffering, so `src` must be cleared too.
    useEffect(
        () => () => {
            releasePlayback(playbackTokenRef.current);
            playbackTokenRef.current = null;
            const audio = audioRef.current;
            if (!audio) return;
            audio.pause();
            audio.onended = null;
            audio.onerror = null;
            audio.src = '';
            audioRef.current = null;
        },
        [],
    );

    const stop = useCallback(() => {
        audioRef.current?.pause();
        requestedIdRef.current = null;
        releasePlayback(playbackTokenRef.current);
        playbackTokenRef.current = null;
        setPlayingId(null);
    }, []);

    /**
     * Play `id` from `url`, or stop if `id` is already the active track.
     * A falsy `url` is a no-op — an empty `src` resolves to the page URL and
     * would fetch the document as audio.
     */
    const toggle = useCallback(
        (id: string, url: string | undefined) => {
            if (requestedIdRef.current === id) {
                stop();
                return;
            }
            if (!url) return;

            if (!audioRef.current) audioRef.current = new Audio();
            else audioRef.current.pause();
            const audio = audioRef.current;

            // Claim exclusive page-wide playback BEFORE setting `requestedIdRef`
            // for the new track so if this hook itself previously owned playback,
            // calling its own `stop()` callback clears the previous track cleanly
            // before we register the new one.
            const token = claimPlayback(stop);
            playbackTokenRef.current = token;

            requestedIdRef.current = id;
            const isStale = () => requestedIdRef.current !== id;
            // Both handlers clear `requestedIdRef` as well as the visible state.
            // Without that, a track that ended or failed would still look
            // "active" to `toggle`, so the next click would stop it instead of
            // retrying — the failed row would need two clicks to play again.
            const clearIfCurrent = () => {
                if (isStale()) return;
                requestedIdRef.current = null;
                releasePlayback(token);
                if (playbackTokenRef.current === token) playbackTokenRef.current = null;
                setPlayingId(null);
            };
            const failIfCurrent = () => {
                if (isStale()) return;
                requestedIdRef.current = null;
                releasePlayback(token);
                if (playbackTokenRef.current === token) playbackTokenRef.current = null;
                setPlayingId(null);
                onErrorRef.current?.();
            };

            audio.src = url;
            audio.onended = clearIfCurrent;
            // Catches mid-stream decode/network failures, which never reject
            // `play()`.
            audio.onerror = failIfCurrent;
            // Declare playback category before play() so iOS ignores the
            // hardware ringer switch (even after recording or app-switching).
            setAudioSessionType('playback');
            audio.play().catch((err: Error) => {
                // Aborts are expected when the user switches rows mid-load.
                if (err?.name === 'AbortError') return;
                failIfCurrent();
            });
            setPlayingId(id);
        },
        [stop],
    );

    return { playingId, toggle, stop };
}
