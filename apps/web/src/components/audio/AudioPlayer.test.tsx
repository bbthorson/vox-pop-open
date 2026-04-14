import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import AudioPlayer from './AudioPlayer';

// Mock wavesurfer.js
vi.mock('wavesurfer.js', () => {
    return {
        default: {
            create: vi.fn().mockReturnValue({
                on: vi.fn(),
                load: vi.fn(),
                playPause: vi.fn(),
                getDuration: vi.fn().mockReturnValue(0),
                destroy: vi.fn(),
                setPlaybackRate: vi.fn(),
            }),
        },
    };
});

// Mock ResizeObserver
global.ResizeObserver = class ResizeObserver {
    observe() { }
    unobserve() { }
    disconnect() { }
};

describe('AudioPlayer', () => {
    it('renders without crashing with valid URL', () => {
        render(<AudioPlayer audioUrl="https://example.com/audio.mp3" />);
        expect(screen.getByRole('button', { name: "Play audio" })).toBeInTheDocument();
        // Verify playback speed button has correct accessible name
        expect(screen.getByRole('button', { name: /playback speed: 1x/i })).toBeInTheDocument();
    });

    it('renders "No audio available" message when audioUrl is missing', () => {
        render(<AudioPlayer audioUrl="" />);
        expect(screen.getByText('No audio available')).toBeInTheDocument();
        // Should not have a play button
        expect(screen.queryByRole('button')).not.toBeInTheDocument();
    });

    it('renders "No audio available" message when audioUrl is undefined', () => {
        render(<AudioPlayer />);
        expect(screen.getByText('No audio available')).toBeInTheDocument();
    });

    it('shows audioDuration in the time display when peaks are provided', () => {
        render(
            <AudioPlayer
                audioUrl="https://example.com/audio.mp3"
                peaks={[0.1, 0.5, 0.3]}
                audioDuration={125}
            />
        );
        // 125 seconds = 2:05 — should appear in the time display
        expect(screen.getByText(/2:05/)).toBeInTheDocument();
    });

    it('shows 0:00 for duration when no audioDuration is provided', () => {
        render(<AudioPlayer audioUrl="https://example.com/audio.mp3" />);
        // Duration defaults to 0, which formatTime renders as 0:00
        expect(screen.getByText(/0:00 \/ 0:00/)).toBeInTheDocument();
    });
});
