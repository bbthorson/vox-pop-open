import React from 'react';
import { render as rtlRender, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ReplyView } from 'shared/types/views';
import { ReplyDetailPanel } from './ReplyDetailPanel';

// The panel writes saved notes back into the reply caches, so it needs a client.
function render(ui: React.ReactElement) {
    const queryClient = new QueryClient();
    return rtlRender(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);
}

const getData = vi.fn();
vi.mock('@vox-pop/web-auth/components/auth/use-authenticated-api', () => ({
    useAuthenticatedApi: () => ({ patchData: vi.fn(), getData }),
}));

// The audio hero constructs a real Audio element via brand-ui's ListenDot (now
// reached through AudioDot), which jsdom can't play; this panel test is about
// the prompt-context line, not playback.
vi.mock('@vox-pop/brand-ui', () => ({
    AudioDot: () => <div data-testid="listen-dot" />,
    DOT_SIZE: { panel: '', editorial: '', editorialWide: '' },
}));

vi.mock('../NotesField', () => ({
    NotesField: () => <div data-testid="notes-field" />,
}));

function makeReply(): ReplyView {
    return {
        record: {
            id: 'r-1',
            promptId: 'p-42',
            authorId: 'u-2',
            status: 'live',
            audioUrl: 'https://cdn.example/a.mp3',
        },
        author: { handle: 'alice', displayName: 'Alice' },
        duration: 12,
    } as unknown as ReplyView;
}

// R9 — the list row's prompt pill only renders for accounts with 2+ prompts, so
// the detail pane was the one surface that never said what the reply answered.
describe('ReplyDetailPanel prompt context (R9)', () => {
    it('names the prompt and links to its detail pane', () => {
        render(
            <ReplyDetailPanel
                reply={makeReply()}
                onBack={vi.fn()}
                promptTitle="What scared you as a kid?"
            />,
        );

        const link = screen.getByRole('link', { name: 'What scared you as a kid?' });
        expect(link.getAttribute('href')).toBe('/?tab=prompts&promptId=p-42');
    });

    it('still links out when the prompt title is unresolved', () => {
        // A deep-linked reply can land on a prompt outside the caller's map.
        render(<ReplyDetailPanel reply={makeReply()} onBack={vi.fn()} />);

        const link = screen.getByRole('link', { name: 'Untitled prompt' });
        expect(link.getAttribute('href')).toBe('/?tab=prompts&promptId=p-42');
    });

    it('renders nothing to link to when no reply is selected', () => {
        render(<ReplyDetailPanel reply={null} onBack={vi.fn()} />);

        expect(screen.getByText('No Reply Selected')).toBeDefined();
        expect(screen.queryByText(/^Reply to/)).toBeNull();
    });
});

/**
 * Download resolves through the BFF rather than linking at the stored blob, so
 * it is an authenticated fetch followed by a synthetic anchor click. These
 * cover the two things that behaviour buys and the one thing it costs: the
 * resolved URL and filename get used, and a failure has to say so instead of
 * silently doing nothing.
 */
describe('ReplyDetailPanel download', () => {
    beforeEach(() => {
        getData.mockReset();
    });

    it('navigates to the resolved rendition URL under the resolved filename', async () => {
        getData.mockResolvedValue({
            url: 'https://api.example/api/v1/media/tok_abc123',
            filename: 'my-show-scary-alice.mp3',
            format: 'mp3',
        });
        const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

        render(<ReplyDetailPanel reply={makeReply()} onBack={vi.fn()} />);
        await userEvent.click(screen.getByRole('button', { name: /download/i }));

        await waitFor(() => expect(click).toHaveBeenCalled());
        expect(getData).toHaveBeenCalledWith('/replies/r-1/download');

        const anchor = click.mock.instances[0] as HTMLAnchorElement;
        expect(anchor.href).toBe('https://api.example/api/v1/media/tok_abc123');
        expect(anchor.download).toBe('my-show-scary-alice.mp3');
    });

    it('reports a failure instead of leaving the button dead', async () => {
        getData.mockRejectedValue(new Error('boom'));
        vi.spyOn(console, 'error').mockImplementation(() => {});

        render(<ReplyDetailPanel reply={makeReply()} onBack={vi.fn()} />);
        await userEvent.click(screen.getByRole('button', { name: /download/i }));

        expect(await screen.findByRole('status')).toBeDefined();
        // Still clickable — the failure is retryable, not terminal.
        expect(screen.getByRole('button', { name: /download/i })).toHaveProperty('disabled', false);
    });
});

// R14 — `{reply.engagementScore && …}` hid a legitimate score of 0, and since
// the section's own guard used the same falsy test, a reply whose only insight
// was a zero score lost the whole Insights block. `ReplyListItem` has always
// used `!= null`.
describe('ReplyDetailPanel engagement score (R14)', () => {
    function withInsights(insights: Partial<ReplyView>) {
        return { ...makeReply(), ...insights } as ReplyView;
    }

    it('renders a zero engagement score', () => {
        render(
            <ReplyDetailPanel
                reply={withInsights({ engagementScore: 0 } as Partial<ReplyView>)}
                onBack={vi.fn()}
            />,
        );
        expect(screen.getByText('Engagement: 0/10')).toBeDefined();
    });

    it('shows the Insights section when a zero score is the only insight', () => {
        render(
            <ReplyDetailPanel
                reply={withInsights({ engagementScore: 0 } as Partial<ReplyView>)}
                onBack={vi.fn()}
            />,
        );
        expect(screen.getByText('Insights')).toBeDefined();
    });

    it('still renders a normal score', () => {
        render(
            <ReplyDetailPanel
                reply={withInsights({ engagementScore: 7 } as Partial<ReplyView>)}
                onBack={vi.fn()}
            />,
        );
        expect(screen.getByText('Engagement: 7/10')).toBeDefined();
    });

    // The inverse: absent is still absent. A guard of `>= 0` or a stray
    // `?? 0` would pass the tests above while inventing a score for every
    // un-enriched reply.
    it('renders no engagement pill when the score is absent', () => {
        render(<ReplyDetailPanel reply={makeReply()} onBack={vi.fn()} />);
        expect(screen.queryByText(/Engagement:/)).toBeNull();
        expect(screen.queryByText('Insights')).toBeNull();
    });
});

describe('ReplyDetailPanel copy transcript', () => {
    it('copies the transcription to the clipboard when present', async () => {
        const writeText = vi.fn().mockResolvedValue(undefined);
        Object.defineProperty(navigator, 'clipboard', {
            value: { writeText },
            configurable: true,
        });

        const reply = { ...makeReply(), transcription: 'Great episode today!' };
        render(<ReplyDetailPanel reply={reply} onBack={vi.fn()} />);

        await userEvent.click(screen.getByTestId('reply-copy-transcript-button'));

        expect(writeText).toHaveBeenCalledWith('Great episode today!');
        expect(await screen.findByText('Copied')).toBeDefined();
    });

    it('omits the copy button when there is no transcription yet', () => {
        render(<ReplyDetailPanel reply={makeReply()} onBack={vi.fn()} />);
        expect(screen.queryByTestId('reply-copy-transcript-button')).toBeNull();
    });
});
