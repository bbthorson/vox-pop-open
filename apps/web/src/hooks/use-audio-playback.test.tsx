import { renderHook, act, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import { useAudioPlayback } from './use-audio-playback';

/**
 * jsdom has no media stack — `HTMLMediaElement.play` is undefined and `src`
 * assignment never fires events. These spies stand in for both.
 */
let play: Mock<() => Promise<void>>;
let pause: Mock<() => void>;

beforeEach(() => {
    play = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    pause = vi.fn<() => void>();
    vi.spyOn(window.HTMLMediaElement.prototype, 'play').mockImplementation(play);
    vi.spyOn(window.HTMLMediaElement.prototype, 'pause').mockImplementation(pause);
});

afterEach(() => vi.restoreAllMocks());

describe('useAudioPlayback', () => {
    it('starts playback and reports the playing id', async () => {
        const { result } = renderHook(() => useAudioPlayback());

        await act(async () => { result.current.toggle('r-1', 'https://x/a.mp3'); });

        expect(play).toHaveBeenCalled();
        expect(result.current.playingId).toBe('r-1');
    });

    it('toggles the active track off', async () => {
        const { result } = renderHook(() => useAudioPlayback());

        await act(async () => { result.current.toggle('r-1', 'https://x/a.mp3'); });
        await act(async () => { result.current.toggle('r-1', 'https://x/a.mp3'); });

        expect(pause).toHaveBeenCalled();
        expect(result.current.playingId).toBeNull();
    });

    it('ignores a falsy url rather than fetching the page as audio', async () => {
        const { result } = renderHook(() => useAudioPlayback());

        await act(async () => { result.current.toggle('r-1', undefined); });

        expect(play).not.toHaveBeenCalled();
        expect(result.current.playingId).toBeNull();
    });

    // The R3 regression: the inbox swallowed rejections and left the row
    // showing Pause with the now-playing ripple animating over silence.
    it('clears the playing state and reports when play() rejects', async () => {
        const onError = vi.fn();
        play.mockRejectedValue(Object.assign(new Error('blocked'), { name: 'NotAllowedError' }));
        const { result } = renderHook(() => useAudioPlayback({ onError }));

        await act(async () => { result.current.toggle('r-1', 'https://x/a.mp3'); });

        await waitFor(() => expect(result.current.playingId).toBeNull());
        expect(onError).toHaveBeenCalledTimes(1);
    });

    it('does not report an AbortError — expected when switching rows mid-load', async () => {
        const onError = vi.fn();
        play.mockRejectedValue(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        const { result } = renderHook(() => useAudioPlayback({ onError }));

        await act(async () => { result.current.toggle('r-1', 'https://x/a.mp3'); });

        expect(onError).not.toHaveBeenCalled();
    });

    it('recovers on the next click after a failure (no double-click to retry)', async () => {
        const onError = vi.fn();
        play.mockRejectedValueOnce(
            Object.assign(new Error('blocked'), { name: 'NotAllowedError' }),
        );
        const { result } = renderHook(() => useAudioPlayback({ onError }));

        await act(async () => { result.current.toggle('r-1', 'https://x/a.mp3'); });
        await waitFor(() => expect(result.current.playingId).toBeNull());

        // Clicking the same row must retry, not be swallowed as a toggle-off —
        // which is what happens if the failure path forgets to clear the
        // requested-id ref.
        play.mockResolvedValue(undefined);
        await act(async () => { result.current.toggle('r-1', 'https://x/a.mp3'); });

        expect(result.current.playingId).toBe('r-1');
    });

    it('clears state when the track ends', async () => {
        const { result } = renderHook(() => useAudioPlayback());
        await act(async () => { result.current.toggle('r-1', 'https://x/a.mp3'); });

        const el = document.querySelector('audio') as HTMLAudioElement | null;
        // The element is constructed via `new Audio()` and never attached, so
        // reach it through the spy's `this` instead.
        const target = el ?? (play.mock.instances[0] as HTMLAudioElement);
        await act(async () => { target.onended?.(new Event('ended')); });

        expect(result.current.playingId).toBeNull();
    });

    it('ignores an ended event from a row the user already switched away from', async () => {
        const { result } = renderHook(() => useAudioPlayback());

        await act(async () => { result.current.toggle('r-1', 'https://x/a.mp3'); });
        const first = play.mock.instances[0] as HTMLAudioElement;
        const staleEnded = first.onended;
        // Guard against a vacuous pass: if the element lookup broke, the
        // optional call below would no-op and the assertion would still hold.
        expect(staleEnded).toBeTypeOf('function');

        await act(async () => { result.current.toggle('r-2', 'https://x/b.mp3'); });
        expect(result.current.playingId).toBe('r-2');

        // r-1's handler fires late — it must not stop r-2.
        await act(async () => { staleEnded!.call(first, new Event('ended')); });

        expect(result.current.playingId).toBe('r-2');
    });

    it('ignores a late error from a superseded row', async () => {
        const onError = vi.fn();
        const { result } = renderHook(() => useAudioPlayback({ onError }));

        await act(async () => { result.current.toggle('r-1', 'https://x/a.mp3'); });
        const first = play.mock.instances[0] as HTMLAudioElement;
        const staleError = first.onerror;
        expect(staleError).toBeTypeOf('function');

        await act(async () => { result.current.toggle('r-2', 'https://x/b.mp3'); });
        await act(async () => {
            (staleError as (e: Event) => void).call(first, new Event('error'));
        });

        expect(result.current.playingId).toBe('r-2');
        expect(onError).not.toHaveBeenCalled();
    });

    it('stop() halts playback', async () => {
        const { result } = renderHook(() => useAudioPlayback());
        await act(async () => { result.current.toggle('r-1', 'https://x/a.mp3'); });

        await act(async () => { result.current.stop(); });

        expect(pause).toHaveBeenCalled();
        expect(result.current.playingId).toBeNull();
    });

    it('detaches handlers before clearing src on unmount', async () => {
        const onError = vi.fn();
        const { result, unmount } = renderHook(() => useAudioPlayback({ onError }));
        await act(async () => { result.current.toggle('r-1', 'https://x/a.mp3'); });
        const el = play.mock.instances[0] as HTMLAudioElement;

        unmount();

        // Clearing `src` fires `error` in a real browser; if teardown cleared it
        // before detaching, unmounting would toast a playback failure.
        expect(el.onerror).toBeNull();
        expect(el.onended).toBeNull();
        expect(onError).not.toHaveBeenCalled();
    });

    it('sets navigator.audioSession.type to playback before play() on iOS WebKit', async () => {
        const audioSession = { type: 'auto' };
        Object.defineProperty(navigator, 'audioSession', {
            value: audioSession,
            configurable: true,
        });
        let sessionTypeAtPlay: string | undefined;
        play.mockImplementationOnce(async () => {
            sessionTypeAtPlay = audioSession.type;
        });

        try {
            const { result } = renderHook(() => useAudioPlayback());
            await act(async () => { result.current.toggle('r-1', 'https://x/a.mp3'); });

            expect(sessionTypeAtPlay).toBe('playback');
        } finally {
            Reflect.deleteProperty(navigator, 'audioSession');
        }
    });
});
