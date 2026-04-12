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
});
