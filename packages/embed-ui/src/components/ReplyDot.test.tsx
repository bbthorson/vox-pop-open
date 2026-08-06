import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ReplyDot } from './ReplyDot';

/**
 * The recorder is the one part of this component that can't run in jsdom
 * (getUserMedia + MediaRecorder). Mocking the hook lets a test walk the phase
 * machine: tap record, then hand back a blob as if the recorder finished.
 */
vi.mock('../hooks/use-audio-recorder', () => ({
    useAudioRecorder: ({ onRecordingComplete }: { onRecordingComplete: (b: Blob) => void }) => ({
        startRecording: vi.fn(),
        stopRecording: () => onRecordingComplete(new Blob(['audio'], { type: 'audio/webm' })),
        isRecording: true,
        analyserNode: null,
    }),
}));

async function recordSomething(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole('button', { name: 'Start recording your reply' }));
    await user.click(await screen.findByRole('button', { name: 'Stop recording' }));
}

describe('ReplyDot review phase', () => {
    it('previews the recording with the shared ListenDot control', async () => {
        const user = userEvent.setup();
        render(<ReplyDot promptId="p1" isEmbed creatorHandle="brad" />);

        await recordSomething(user);

        // Named for what it plays — this is ListenDot, not the hand-rolled
        // "Play preview" button it replaced.
        expect(
            await screen.findByRole('button', { name: 'Play your recording' }),
        ).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Discard recording' })).toBeInTheDocument();
    });

    it('toggles the preview to pause on play', async () => {
        const user = userEvent.setup();
        render(<ReplyDot promptId="p1" isEmbed creatorHandle="brad" />);

        await recordSomething(user);
        await user.click(await screen.findByRole('button', { name: 'Play your recording' }));

        expect(
            await screen.findByRole('button', { name: 'Pause your recording' }),
        ).toBeInTheDocument();
    });

    it('routes a failed preview to the consumer error sink', async () => {
        // Previously `play().catch(console.error)` — a failed preview left the
        // button dead and said nothing anywhere the responder could see.
        vi.spyOn(window.HTMLMediaElement.prototype, 'play').mockRejectedValue(
            new DOMException('blocked', 'NotAllowedError'),
        );
        const onError = vi.fn();
        const user = userEvent.setup();
        render(<ReplyDot promptId="p1" isEmbed creatorHandle="brad" onError={onError} />);

        await recordSomething(user);
        await user.click(await screen.findByRole('button', { name: 'Play your recording' }));

        await waitFor(() =>
            expect(onError).toHaveBeenCalledWith(
                'Your browser blocked playback — tap play again.',
            ),
        );
    });

    it('returns to idle when the recording is discarded', async () => {
        const user = userEvent.setup();
        render(<ReplyDot promptId="p1" isEmbed creatorHandle="brad" />);

        await recordSomething(user);
        await user.click(await screen.findByRole('button', { name: 'Discard recording' }));

        expect(
            await screen.findByRole('button', { name: 'Start recording your reply' }),
        ).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Play your recording' })).not.toBeInTheDocument();
    });
});
