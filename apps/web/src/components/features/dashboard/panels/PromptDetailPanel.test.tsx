import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ProfileView, PromptView, ReplyView } from 'shared/types/views';
import { PromptDetailPanel } from './PromptDetailPanel';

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

describe('PromptDetailPanel', () => {
    it('lists the prompt\'s replies (punch-list #6)', () => {
        render(
            <PromptDetailPanel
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
            <PromptDetailPanel
                prompt={makePrompt()}
                replies={[]}
                isLoadingReplies={false}
                onBack={vi.fn()}
            />,
            { wrapper: Wrapper },
        );

        expect(screen.getByText(/No replies yet/)).toBeDefined();
    });

    // Post-publish distribute step (tech-debt #4b, archived to
    // docs/archive/tech-debt-resolved-2026H1.md). The callout is the whole
    // reason `/prompts/new` now lands here instead of on the Replies inbox.
    it('leads with the share callout when the prompt was just published', async () => {
        render(
            <PromptDetailPanel
                prompt={makePrompt()}
                replies={[]}
                isLoadingReplies={false}
                onBack={vi.fn()}
                justPublished
            />,
            { wrapper: Wrapper },
        );

        const callout = screen.getByTestId('prompt-published-share-callout');
        expect(callout).toBeDefined();

        // Inline, NOT auto-opened: the dialog appears only once the creator
        // asks for it, so it never lands on top of the mobile pane transition.
        expect(screen.queryByRole('dialog')).toBeNull();

        fireEvent.click(screen.getByTestId('prompt-published-share-button'));
        await waitFor(() => expect(screen.getByRole('dialog')).toBeDefined());
        expect(screen.getByTestId('share-prompt-url').getAttribute('value')).toContain(
            '/@alice/p-1',
        );
    });

    it('omits the share callout on an ordinary prompt selection', () => {
        render(
            <PromptDetailPanel
                prompt={makePrompt()}
                replies={[]}
                isLoadingReplies={false}
                onBack={vi.fn()}
            />,
            { wrapper: Wrapper },
        );

        expect(screen.queryByTestId('prompt-published-share-callout')).toBeNull();
        // The header share action is still there — the callout is the extra
        // nudge, not the only way in.
        expect(screen.getByLabelText('Share prompt')).toBeDefined();
    });

    it('dismissing the callout calls back so the tab can drop the signal', () => {
        const onDismiss = vi.fn();
        render(
            <PromptDetailPanel
                prompt={makePrompt()}
                replies={[]}
                isLoadingReplies={false}
                onBack={vi.fn()}
                justPublished
                onDismissJustPublished={onDismiss}
            />,
            { wrapper: Wrapper },
        );

        fireEvent.click(screen.getByLabelText('Dismiss share suggestion'));
        expect(onDismiss).toHaveBeenCalledOnce();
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
            <PromptDetailPanel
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
            <PromptDetailPanel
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

/**
 * The engagement and sentiment sections — the F4 rollup. The point of these
 * cases is that a gated account and a still-scoring one never get each other's
 * copy (`docs/features/dashboard-prompt-analytics.md`).
 */
describe('PromptDetailPanel — engagement rollup', () => {
    const renderWith = (analytics: PromptView['analytics']) =>
        render(
            <PromptDetailPanel
                prompt={{ ...makePrompt(), analytics }}
                replies={[]}
                isLoadingReplies={false}
                onBack={vi.fn()}
            />,
            { wrapper: Wrapper },
        );

    it('shows the average and the sentiment split once replies are scored', () => {
        renderWith({
            avgEngagementScore: 7.25,
            sentimentBreakdown: { positive: 3, neutral: 0, negative: 1 },
            enrichment: { scored: 4, pending: 0, gated: 0 },
        });

        expect(screen.getByText('7.3 / 10')).toBeDefined();
        expect(screen.getByRole('img', { name: /3 positive, 0 neutral, 1 negative/ })).toBeDefined();
    });

    it('shows the upsell, not "scored when enrichment completes", when every reply is gated', () => {
        renderWith({
            avgEngagementScore: null,
            sentimentBreakdown: { positive: 0, neutral: 0, negative: 0 },
            enrichment: { scored: 0, pending: 0, gated: 4 },
        });

        expect(screen.getByText('Not included in your plan')).toBeDefined();
        expect(screen.getByText('See plans →')).toBeDefined();
        expect(screen.queryByText(/scored when AI enrichment completes/)).toBeNull();
    });

    it('promises scores only while replies are actually pending', () => {
        renderWith({
            avgEngagementScore: null,
            sentimentBreakdown: { positive: 0, neutral: 0, negative: 0 },
            enrichment: { scored: 0, pending: 2, gated: 0 },
        });

        expect(screen.getByText('Scoring replies…')).toBeDefined();
        expect(screen.getByText(/scored when AI enrichment completes/)).toBeDefined();
        expect(screen.queryByText('See plans →')).toBeNull();
    });

    it('makes no promise when there is no rollup at all', () => {
        renderWith(undefined);

        expect(screen.getByText('No scored replies yet')).toBeDefined();
        expect(screen.getByText('No sentiment data yet.')).toBeDefined();
    });
});
