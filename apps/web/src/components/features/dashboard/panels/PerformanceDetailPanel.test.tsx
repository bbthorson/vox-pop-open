import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ProfileView, PromptView, ReplyView } from 'shared/types/views';
import { PerformanceDetailPanel } from './PerformanceDetailPanel';

vi.mock('@vox-pop/web-auth/lib/firebase/client', () => ({
    app: undefined,
    auth: { onAuthStateChanged: vi.fn(), currentUser: null },
    db: {},
}));

vi.mock('@vox-pop/web-auth/components/auth/use-authenticated-api', () => ({
    useAuthenticatedApi: () => ({ patchData: vi.fn(), getData: vi.fn() }),
}));

const mockToastError = vi.fn();
vi.mock('sonner', () => ({
    toast: { success: vi.fn(), error: (...args: unknown[]) => mockToastError(...args) },
}));

function makePrompt(): PromptView {
    return {
        record: {
            id: 'p-1',
            authorId: 'viewer-1',
            title: 'Prompt One',
            status: 'live',
            createdAt: new Date('2026-01-01'),
        },
        author: { id: 'viewer-1', handle: 'alice' } as unknown as ProfileView,
        // Deliberately disagrees with the two replies below: the metric counts
        // the whole thread, the list shows direct replies. See the panel.
        replyCount: 5,
        likeCount: 0,
        visibility: 'public',
    } as unknown as PromptView;
}

function makeReplies(): ReplyView[] {
    return [
        {
            record: {
                id: 'r-1',
                promptId: 'p-1',
                status: 'live',
                createdAt: new Date('2026-01-02'),
                audioUrl: 'https://example.com/r1.mp3',
            },
            transcription: 'First reply here',
            author: { id: 'u-bob', handle: 'bob', displayName: 'Bob' },
        },
        {
            record: {
                id: 'r-2',
                promptId: 'p-1',
                status: 'live',
                createdAt: new Date('2026-01-03'),
                audioUrl: 'https://example.com/r2.mp3',
            },
            transcription: 'Second reply here',
            author: { id: 'u-carol', handle: 'carol', displayName: 'Carol' },
        },
    ] as unknown as ReplyView[];
}

function Wrapper({ children }: { children: React.ReactNode }) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

describe('PerformanceDetailPanel', () => {
    it('lists the prompt\'s replies (punch-list #6)', () => {
        render(
            <PerformanceDetailPanel
                prompt={makePrompt()}
                replies={makeReplies()}
                isLoadingReplies={false}
                onBack={vi.fn()}
            />,
            { wrapper: Wrapper },
        );

        expect(screen.getByRole('heading', { name: 'Replies' })).toBeDefined();
        expect(screen.getByText('First reply here')).toBeDefined();
        expect(screen.getByText('Second reply here')).toBeDefined();
    });

    it('shows an empty state rather than a bare list when there are no replies', () => {
        render(
            <PerformanceDetailPanel
                prompt={makePrompt()}
                replies={[]}
                isLoadingReplies={false}
                onBack={vi.fn()}
            />,
            { wrapper: Wrapper },
        );

        expect(screen.getByText(/No replies yet/)).toBeDefined();
    });

    it('does not leave the row stuck on Pause when playback fails', async () => {
        // jsdom has no media stack: HTMLMediaElement.play is undefined, so stub
        // it to the rejection a real browser gives for an autoplay block.
        const play = vi.fn().mockRejectedValue(
            Object.assign(new Error('blocked'), { name: 'NotAllowedError' }),
        );
        vi.spyOn(window.HTMLMediaElement.prototype, 'play').mockImplementation(play);
        vi.spyOn(window.HTMLMediaElement.prototype, 'pause').mockImplementation(vi.fn());

        render(
            <PerformanceDetailPanel
                prompt={makePrompt()}
                replies={makeReplies()}
                isLoadingReplies={false}
                onBack={vi.fn()}
            />,
            { wrapper: Wrapper },
        );

        fireEvent.click(screen.getByText('First reply here'));

        await waitFor(() => expect(play).toHaveBeenCalled());
        // The indicator must fall back to Play — the bug was that it stuck on
        // Pause forever because only a toast fired.
        await waitFor(() => expect(mockToastError).toHaveBeenCalledWith('Playback failed'));
        await waitFor(() =>
            expect(screen.queryByLabelText(/Pause/i)).toBeNull(),
        );
    });

    it('renders the reply-count metric while replies are still loading', () => {
        render(
            <PerformanceDetailPanel
                prompt={makePrompt()}
                replies={[]}
                isLoadingReplies
                onBack={vi.fn()}
            />,
            { wrapper: Wrapper },
        );

        // The metric comes off the prompt, so it must not wait on the thread read.
        expect(screen.getByText('5')).toBeDefined();
        expect(screen.queryByText(/No replies yet/)).toBeNull();
    });
});
