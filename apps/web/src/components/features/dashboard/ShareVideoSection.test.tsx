import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import type { PromptView, ProfileView } from 'shared/types/views';
import { SharePromptDialog } from './SharePromptDialog';
import { canMakeShareVideo, promptAudioPath, shareVideoInput } from './ShareVideoSection';

function makePrompt(overrides?: Partial<PromptView>): PromptView {
    return {
        record: {
            id: 'p-1',
            authorId: 'u-1',
            title: 'What is one tip for a first-time guest?',
            status: 'live',
            createdAt: new Date(),
            audioUrl: 'https://api.antiphony.dev/api/v1/audio?url=blobs/app/cid',
            waveformPeaks: [0.1, 0.4],
        },
        author: { id: 'u-1', handle: 'alice', avatarUrl: null } as unknown as ProfileView,
        replyCount: 0,
        likeCount: 0,
        visibility: 'public',
        viewerIsAuthor: true,
        durationMs: 30_000,
        transcriptSegments: [{ startMs: 0, endMs: 1000, text: 'Hi' }],
        ...overrides,
    } as unknown as PromptView;
}

describe('canMakeShareVideo', () => {
    it('is offered to the prompt author only', () => {
        expect(canMakeShareVideo(makePrompt())).toBe(true);
        expect(canMakeShareVideo(makePrompt({ viewerIsAuthor: false }))).toBe(false);
        expect(canMakeShareVideo(makePrompt({ viewerIsAuthor: undefined }))).toBe(false);
    });
});

const noApi = { getBlob: vi.fn() };

describe('shareVideoInput', () => {
    it('reads captions and waveform from what Antiphony produced', () => {
        const input = shareVideoInput(makePrompt(), noApi);
        expect(input.segments).toEqual([{ startMs: 0, endMs: 1000, text: 'Hi' }]);
        expect(input.waveformPeaks).toEqual([0.1, 0.4]);
        expect(input.handle).toBe('alice');
        expect(input.link.endsWith('/@alice')).toBe(true);
    });

    it("fetches the audio through the BFF's author-only route, never from the Antiphony URL", async () => {
        const bytes = new Uint8Array([1, 2, 3]);
        // jsdom's Blob has no `arrayBuffer()`; browsers all do.
        const getBlob = vi.fn(async () =>
            Object.assign(new Blob([bytes], { type: 'audio/webm' }), { arrayBuffer: async () => bytes.buffer }),
        );
        const signal = new AbortController().signal;

        const input = shareVideoInput(makePrompt(), { getBlob });
        const out = await input.fetchAudio(signal);

        expect(getBlob).toHaveBeenCalledWith('/prompts/p-1/audio', { signal });
        expect(new Uint8Array(out)).toEqual(bytes);
        expect(JSON.stringify(getBlob.mock.calls)).not.toContain('antiphony.dev');
    });

    it('encodes the prompt id into the path', () => {
        expect(promptAudioPath('a/b?c')).toBe('/prompts/a%2Fb%3Fc/audio');
    });
});

describe('SharePromptDialog share video', () => {
    it('shows the action to the author, explained as unavailable where WebCodecs is missing', async () => {
        // jsdom has no WebCodecs, which is exactly the unsupported-browser case.
        render(<SharePromptDialog prompt={makePrompt()} open onOpenChange={() => {}} />);
        expect(await screen.findByTestId('share-video-blocked')).toBeDefined();
        const button = screen.getByTestId('share-video-button');
        expect(button.hasAttribute('disabled')).toBe(true);
        expect(screen.getByText(/can't make videos/)).toBeDefined();
    });

    it('does not show the action to anyone but the author', () => {
        render(
            <SharePromptDialog
                prompt={makePrompt({ viewerIsAuthor: false })}
                open
                onOpenChange={() => {}}
            />,
        );
        expect(screen.queryByTestId('share-video-section')).toBeNull();
    });

    it('explains legacy over-length prompts instead of failing', async () => {
        render(
            <SharePromptDialog
                prompt={makePrompt({ durationMs: 400_000 })}
                open
                onOpenChange={() => {}}
            />,
        );
        expect(await screen.findByText(/too long for a social video/)).toBeDefined();
    });
});
