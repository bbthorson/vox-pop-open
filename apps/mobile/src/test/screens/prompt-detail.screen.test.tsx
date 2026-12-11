import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { InboxRow } from '@/db';
import type { PromptItem } from '@/services/prompt-wire';
import { router, setParams } from '../expo-router-stub';
import PromptDetailScreen from '../../../app/prompts/[id]';

/**
 * `app/prompts/[id].tsx` — the prompt's performance screen.
 *
 * Data hooks are mocked, so these tests pin what the screen does with the data
 * it is given: which sections appear, what they say, and where taps go. The
 * wording itself is owned (and unit-tested) by `describePromptPerformance`;
 * here we only check that the screen puts it on the page.
 */

const state = vi.hoisted(() => ({
    prompts: [] as unknown[],
    isLoading: false,
    rows: [] as unknown[],
    handle: 'brendan' as string | null,
    profileLoaded: true,
    setStatus: vi.fn(),
    requestCaptions: vi.fn(),
    captionsError: null as unknown,
}));

vi.mock('@/hooks/use-prompts', () => ({
    usePrompts: () => ({ data: state.prompts, isLoading: state.isLoading }),
    useSetPromptStatus: () => ({ mutate: state.setStatus, isPending: false }),
    useRequestCaptions: () => ({
        mutate: state.requestCaptions,
        isPending: false,
        isError: state.captionsError != null,
        error: state.captionsError,
    }),
}));
vi.mock('@/hooks/use-inbox', () => ({
    useInboxFeed: () => ({ rows: state.rows, isLoading: false }),
}));
vi.mock('@/hooks/use-profile', () => ({
    useProfile: () => ({
        data: state.handle ? { handle: state.handle } : null,
        isSuccess: state.profileLoaded,
    }),
}));
// The share sheet reaches into the clipboard and the native share API.
vi.mock('@/components/SharePromptSheet', () => ({
    SharePromptSheet: ({ target }: { target: { handle: string; promptId: string } | null }) =>
        target ? <div data-testid="share-sheet">{`${target.handle}/${target.promptId}`}</div> : null,
}));

function prompt(overrides: Partial<PromptItem> = {}): PromptItem {
    return {
        id: 'p1',
        uri: 'at://did:plc:me/dev.antiphony.audio.post/p1',
        title: 'What did you think of the finale?',
        audioUrl: null,
        durationMs: null,
        replyCount: 3,
        status: 'live',
        createdAt: 0,
        lastReplyAt: null,
        transcriptStatus: null,
        ...overrides,
    };
}

function row(overrides: Partial<InboxRow> = {}): InboxRow {
    return {
        id: 'r1',
        prompt_id: 'p1',
        caller_uid: 'u1',
        caller_label: 'Ada',
        audio_url: null,
        duration_ms: 12_000,
        transcript: 'Loved it',
        summary: null,
        sentiment: null,
        energy_level: null,
        engagement_score: null,
        is_unread: 0,
        status: 'live',
        notes: null,
        local_dirty: null,
        created_at: Date.now(),
        updated_at: Date.now(),
        ...overrides,
    };
}

beforeEach(() => {
    state.prompts = [prompt()];
    state.isLoading = false;
    state.rows = [];
    state.handle = 'brendan';
    state.profileLoaded = true;
    state.setStatus.mockClear();
    state.requestCaptions.mockClear();
    state.captionsError = null;
    setParams({ id: 'p1' });
});

describe('prompt detail screen', () => {
    it('shows the title and the four performance sections', () => {
        render(<PromptDetailScreen />);
        expect(screen.getByText('What did you think of the finale?')).toBeTruthy();
        expect(screen.getByText('Reach')).toBeTruthy();
        expect(screen.getByText('Avg engagement')).toBeTruthy();
        expect(screen.getByText('Sentiment')).toBeTruthy();
        // Once as the summary stat, once as the section heading.
        expect(screen.getAllByText('Replies')).toHaveLength(2);
    });

    it('says "not tracked" rather than 0 views for a prompt that predates the counters', () => {
        render(<PromptDetailScreen />);
        expect(screen.getByText(/Not tracked/)).toBeTruthy();
        expect(screen.queryByText('Views')).toBeNull();
    });

    it('shows views and a dash for the reply rate below the view floor', () => {
        state.prompts = [prompt({ analytics: { views: 10 } })];
        render(<PromptDetailScreen />);
        expect(screen.getByText('Views')).toBeTruthy();
        expect(screen.getByText('10')).toBeTruthy();
        expect(screen.getByLabelText('Reply rate unknown')).toBeTruthy();
    });

    it('renders the sentiment legend counts when replies are scored', () => {
        state.prompts = [
            prompt({
                analytics: {
                    views: 100,
                    avgEngagementScore: 8,
                    sentimentBreakdown: { positive: 2, neutral: 1, negative: 0 },
                    enrichment: { scored: 3, pending: 0, gated: 0 },
                },
            }),
        ];
        render(<PromptDetailScreen />);
        expect(screen.getByText('8.0 / 10')).toBeTruthy();
        expect(screen.getByText('Positive 2')).toBeTruthy();
        expect(screen.getByText('Negative 0')).toBeTruthy();
    });

    it('tells a gated account its plan does not score sentiment', () => {
        state.prompts = [
            prompt({ analytics: { views: 1, enrichment: { scored: 0, pending: 0, gated: 2 } } }),
        ];
        render(<PromptDetailScreen />);
        expect(screen.getByText(/isn.t included in your plan/)).toBeTruthy();
    });

    it('lists the prompt\'s replies and opens one on tap', () => {
        state.rows = [row()];
        render(<PromptDetailScreen />);
        fireEvent.click(screen.getByTestId('prompt-reply-r1'));
        expect(router.push).toHaveBeenCalledWith('/replies/r1');
    });

    it('invites sharing when there are no replies', () => {
        render(<PromptDetailScreen />);
        expect(screen.getByText(/No replies yet/)).toBeTruthy();
    });

    it('archives a live prompt and restores an archived one', () => {
        const { unmount } = render(<PromptDetailScreen />);
        fireEvent.click(screen.getByTestId('prompt-detail-status'));
        expect(state.setStatus).toHaveBeenCalledWith({ promptId: 'p1', status: 'archived' });
        unmount();

        state.prompts = [prompt({ status: 'archived' })];
        render(<PromptDetailScreen />);
        fireEvent.click(screen.getByTestId('prompt-detail-status'));
        expect(state.setStatus).toHaveBeenLastCalledWith({ promptId: 'p1', status: 'live' });
    });

    it('opens the share sheet with the prompt link', () => {
        render(<PromptDetailScreen />);
        fireEvent.click(screen.getByTestId('prompt-detail-share'));
        expect(screen.getByTestId('share-sheet').textContent).toBe('brendan/p1');
    });

    it('does not offer sharing before a handle is claimed', () => {
        state.handle = null;
        render(<PromptDetailScreen />);
        fireEvent.click(screen.getByTestId('prompt-detail-share'));
        expect(screen.queryByTestId('share-sheet')).toBeNull();
    });

    it('explains the missing share link and points to the profile settings', () => {
        state.handle = null;
        render(<PromptDetailScreen />);
        expect(screen.getByTestId('share-needs-handle')).toBeTruthy();
        fireEvent.click(screen.getByTestId('share-needs-handle-action'));
        expect(router.push).toHaveBeenCalledWith('/settings/profile');
    });

    it('does not show the handle notice when a handle exists', () => {
        render(<PromptDetailScreen />);
        expect(screen.queryByTestId('share-needs-handle')).toBeNull();
    });

    describe('captions', () => {
        const audioUrl = 'https://cdn.example/p.m4a';

        it('shows nothing for a prompt with no audio', () => {
            render(<PromptDetailScreen />);
            expect(screen.queryByTestId('prompt-captions')).toBeNull();
        });

        it('offers captions on a prompt that never had them, and asks on tap', () => {
            state.prompts = [prompt({ audioUrl })];
            render(<PromptDetailScreen />);
            expect(screen.getByTestId('prompt-captions-missing').textContent).toMatch(/no captions yet/);
            fireEvent.click(screen.getByTestId('prompt-captions-add'));
            expect(state.requestCaptions).toHaveBeenCalledWith('p1');
        });

        it('offers a retry after a failed transcript', () => {
            state.prompts = [prompt({ audioUrl, transcriptStatus: 'failed' })];
            render(<PromptDetailScreen />);
            expect(screen.getByTestId('prompt-captions-missing').textContent).toMatch(/couldn.t be made/);
            expect(screen.getByTestId('prompt-captions-add')).toBeTruthy();
        });

        it('shows progress, not the button, while captions are being made', () => {
            state.prompts = [prompt({ audioUrl, transcriptStatus: 'pending' })];
            render(<PromptDetailScreen />);
            expect(screen.getByTestId('prompt-captions-pending')).toBeTruthy();
            expect(screen.queryByTestId('prompt-captions-add')).toBeNull();
        });

        it('says captions are on once ready', () => {
            state.prompts = [prompt({ audioUrl, transcriptStatus: 'ready' })];
            render(<PromptDetailScreen />);
            expect(screen.getByTestId('prompt-captions-ready')).toBeTruthy();
            expect(screen.queryByTestId('prompt-captions-add')).toBeNull();
        });

        it('explains a rate-limited request', async () => {
            const { ApiError } = await import('@/lib/api-error');
            state.prompts = [prompt({ audioUrl })];
            state.captionsError = new ApiError('slow down', 429);
            render(<PromptDetailScreen />);
            expect(screen.getByText(/Too many tries/)).toBeTruthy();
        });
    });

    it('says so when the prompt id is unknown', () => {
        setParams({ id: 'missing' });
        render(<PromptDetailScreen />);
        expect(screen.getByText(/isn.t available/)).toBeTruthy();
    });
});
