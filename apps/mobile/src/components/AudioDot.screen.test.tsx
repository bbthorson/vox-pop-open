import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, fireEvent } from '@testing-library/react';
import { AudioDot } from './AudioDot';

const playMock = vi.fn();
const pauseMock = vi.fn();
const seekToMock = vi.fn();
const setAudioModeAsyncMock = vi.fn(async (_mode?: unknown) => undefined);
let mockStatus = {
    playing: false,
    currentTime: 0,
    duration: 10,
    isLoaded: true,
    isBuffering: false,
    didJustFinish: false,
};

vi.mock('expo-audio', () => ({
    setAudioModeAsync: (mode: unknown) => setAudioModeAsyncMock(mode),
    useAudioPlayer: () => ({ play: playMock, pause: pauseMock, seekTo: seekToMock }),
    useAudioPlayerStatus: () => mockStatus,
}));

describe('AudioDot', () => {
    beforeEach(() => {
        setAudioModeAsyncMock.mockClear();
        mockStatus = {
            playing: false,
            currentTime: 0,
            duration: 10,
            isLoaded: true,
            isBuffering: false,
            didJustFinish: false,
        };
    });

    it('starts playback and fires onPlay when tapped while idle', () => {
        const onPlay = vi.fn();
        const { getByTestId } = render(
            <AudioDot url="https://cdn.example/reply.mp3" durationMs={10_000} onPlay={onPlay} testID="reply-audio" />,
        );

        const toggle = getByTestId('reply-audio-toggle');
        expect(toggle.getAttribute('aria-label')).toBe('Play');

        fireEvent.click(toggle);
        expect(setAudioModeAsyncMock).toHaveBeenCalledWith({ playsInSilentMode: true });
        expect(playMock).toHaveBeenCalledTimes(1);
        expect(onPlay).toHaveBeenCalledTimes(1);
        expect(seekToMock).not.toHaveBeenCalled();
    });

    it('pauses when tapped while playing without firing onPlay', () => {
        mockStatus = { ...mockStatus, playing: true, currentTime: 4 };
        const onPlay = vi.fn();
        const { getByTestId } = render(
            <AudioDot url="https://cdn.example/reply.mp3" onPlay={onPlay} subject="reply" testID="reply-audio" />,
        );

        const toggle = getByTestId('reply-audio-toggle');
        expect(toggle.getAttribute('aria-label')).toBe('Pause reply');

        fireEvent.click(toggle);
        expect(pauseMock).toHaveBeenCalledTimes(1);
        expect(onPlay).not.toHaveBeenCalled();
    });

    it('seeks to 0 before replaying a finished clip', () => {
        mockStatus = { ...mockStatus, playing: false, currentTime: 10, didJustFinish: true };
        const { getByTestId } = render(
            <AudioDot url="https://cdn.example/reply.mp3" testID="reply-audio" />,
        );

        fireEvent.click(getByTestId('reply-audio-toggle'));
        expect(seekToMock).toHaveBeenCalledWith(0);
        expect(playMock).toHaveBeenCalledTimes(1);
    });
});
