import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import type { ReplyView } from 'shared/types/views';
import { ReplyFeedPanel } from './ReplyFeedPanel';

const playback = vi.hoisted(() => ({ onError: undefined as undefined | (() => void) }));
vi.mock('@/hooks/use-audio-playback', () => ({
    useAudioPlayback: (opts: { onError?: () => void } = {}) => {
        playback.onError = opts.onError;
        return { playingId: null, toggle: vi.fn() };
    },
}));

const fakeQueryClient = vi.hoisted(() => ({}));
vi.mock('@tanstack/react-query', async (orig) => ({
    ...(await orig<typeof import('@tanstack/react-query')>()),
    useQueryClient: () => fakeQueryClient,
}));

vi.mock('@/hooks/reply-cache', () => ({ invalidateReplyCaches: vi.fn() }));
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));

const { invalidateReplyCaches } = await import('@/hooks/reply-cache');

function makeReply(id: string): ReplyView {
    return {
        record: {
            id,
            promptId: 'p-1',
            authorId: 'u-1',
            status: 'live',
            audioUrl: 'https://cdn.example/a.mp3',
            createdAt: new Date('2026-08-01').toISOString(),
        },
        author: { handle: 'alice' },
        duration: 10,
    } as unknown as ReplyView;
}

const baseProps = {
    promptsById: new Map(),
    allPrompts: [],
    isLoading: false,
    filters: { promptId: null, status: 'live', readStatus: 'all' },
    onChangeFilters: vi.fn(),
    onSelectReply: vi.fn(),
    // Required by the component (it seeds the search field's open state from
    // the query's length), and the `as unknown as` cast below is what let it be
    // omitted — every test that did not set it was relying on a prop the real
    // caller always passes.
    searchQuery: '',
    onSearchQueryChange: vi.fn(),
} as unknown as React.ComponentProps<typeof ReplyFeedPanel>;

/**
 * The View picker is hidden while search is open, but `RepliesTab` keeps
 * passing `status`/`readStatus` into `useReplySearch` — so the filter is still
 * narrowing the results the user is looking at. These cover the line that keeps
 * that honest.
 */
describe('ReplyFeedPanel search scope', () => {
    it('names the active view alongside the result count while searching', () => {
        render(
            <ReplyFeedPanel
                {...baseProps}
                replies={[makeReply('r-1'), makeReply('r-2')]}
                searchQuery="beep"
                isSearchMode
            />,
        );

        expect(screen.getByTestId('reply-search-scope').textContent).toBe('2 results · Live');
    });

    it('singularises a lone result', () => {
        render(
            <ReplyFeedPanel
                {...baseProps}
                replies={[makeReply('r-1')]}
                searchQuery="beep"
                isSearchMode
            />,
        );

        expect(screen.getByTestId('reply-search-scope').textContent).toBe('1 result · Live');
    });

    it('reports the scope of a non-default view', () => {
        render(
            <ReplyFeedPanel
                {...baseProps}
                filters={{ promptId: null, status: 'archived', readStatus: 'all' }}
                replies={[makeReply('r-1')]}
                searchQuery="beep"
                isSearchMode
            />,
        );

        expect(screen.getByTestId('reply-search-scope').textContent).toBe('1 result · Archived');
    });

    it('says so while the request is still in flight rather than claiming zero', () => {
        render(
            <ReplyFeedPanel
                {...baseProps}
                replies={[]}
                searchQuery="beep"
                isSearchMode
                isSearching
            />,
        );

        expect(screen.getByTestId('reply-search-scope').textContent).toBe('Searching… · Live');
    });

    it('stays out of the way when not searching — the View picker is visible then', () => {
        render(<ReplyFeedPanel {...baseProps} replies={[makeReply('r-1')]} searchQuery="" />);

        expect(screen.queryByTestId('reply-search-scope')).toBeNull();
        expect(screen.getByLabelText('View')).toBeDefined();
    });
});

/**
 * The prompt filter is applied by clicking the pill on a reply row — and that
 * pill used to be the only way to remove it too. Scope the feed to a prompt,
 * then switch the View to one with no replies for it, and every row vanishes
 * along with every pill: the filter stayed on, the URL kept carrying it, and the
 * only control on screen was a View picker that could not touch it. These cover
 * the chip that is now both the readout and the off switch.
 */
describe('ReplyFeedPanel prompt filter', () => {
    const promptsById = new Map([
        ['p-1', { record: { id: 'p-1', title: 'Sourdough starter' } }],
    ]) as unknown as React.ComponentProps<typeof ReplyFeedPanel>['promptsById'];

    it('renders no chip when no prompt filter is applied', () => {
        render(<ReplyFeedPanel {...baseProps} replies={[makeReply('r-1')]} />);

        expect(screen.queryByTestId('reply-prompt-filter-chip')).toBeNull();
    });

    it('names the prompt the feed is scoped to', () => {
        render(
            <ReplyFeedPanel
                {...baseProps}
                promptsById={promptsById}
                filters={{ promptId: 'p-1', status: 'live', readStatus: 'all' }}
                replies={[makeReply('r-1')]}
            />,
        );

        expect(screen.getByTestId('reply-prompt-filter-chip').textContent).toContain(
            'Sourdough starter',
        );
    });

    it('stays visible — and clearable — when the filter matches nothing', () => {
        const onChangeFilters = vi.fn();
        render(
            <ReplyFeedPanel
                {...baseProps}
                promptsById={promptsById}
                filters={{ promptId: 'p-1', status: 'archived', readStatus: 'all' }}
                replies={[]}
                onChangeFilters={onChangeFilters}
            />,
        );

        // This is the exact state that used to be a dead end: zero rows, so zero
        // pills, so nothing left to click.
        const chip = screen.getByTestId('reply-prompt-filter-chip');
        chip.click();

        expect(onChangeFilters).toHaveBeenCalledWith(
            expect.objectContaining({ promptId: null, status: 'archived' }),
        );
    });

    it('clears a filter for a prompt that is not in the viewer\'s list', () => {
        const onChangeFilters = vi.fn();
        render(
            <ReplyFeedPanel
                {...baseProps}
                filters={{ promptId: 'p-gone', status: 'live', readStatus: 'all' }}
                replies={[]}
                onChangeFilters={onChangeFilters}
            />,
        );

        // Arrives on a deep link for a prompt the map cannot resolve. Being
        // stuck is worst precisely here, so the chip renders anyway.
        const chip = screen.getByTestId('reply-prompt-filter-chip');
        expect(chip.textContent).toContain('One prompt');
        chip.click();

        expect(onChangeFilters).toHaveBeenCalledWith(
            expect.objectContaining({ promptId: null }),
        );
    });

    it('tells the user which control will help when a prompt filter empties the list', () => {
        render(
            <ReplyFeedPanel
                {...baseProps}
                promptsById={promptsById}
                filters={{ promptId: 'p-1', status: 'archived', readStatus: 'all' }}
                replies={[]}
            />,
        );

        // The old copy said "Adjust the filters above", and the only filter
        // above could not clear this one.
        expect(screen.getByText(/Clear the prompt filter above/)).toBeDefined();
    });
});

describe('ReplyFeedPanel playback failure', () => {
    it('refetches the replies, since a signed audio URL may simply have expired', () => {
        render(<ReplyFeedPanel {...baseProps} replies={[makeReply('r-1')]} />);

        playback.onError?.();

        expect(invalidateReplyCaches).toHaveBeenCalledWith(fakeQueryClient);
    });
});

describe('ReplyFeedPanel empty-state CTAs', () => {
    it('offers a New prompt CTA when the creator has zero prompts', () => {
        render(<ReplyFeedPanel {...baseProps} allPrompts={[]} replies={[]} />);

        expect(screen.getByText('Record your first prompt')).toBeDefined();
        const cta = screen.getByTestId('inbox-empty-new-prompt');
        expect(cta.getAttribute('href')).toBe('/prompts/new');
    });

    it('offers a View your prompts link when prompts exist but no replies have arrived yet', () => {
        const prompt = { record: { id: 'p-1', title: 'First question' } } as unknown as NonNullable<
            React.ComponentProps<typeof ReplyFeedPanel>['allPrompts'][number]
        >;
        render(<ReplyFeedPanel {...baseProps} allPrompts={[prompt]} replies={[]} />);

        expect(screen.getByText('No replies yet')).toBeDefined();
        const link = screen.getByTestId('inbox-empty-view-prompts');
        expect(link.getAttribute('href')).toBe('/?tab=prompts');
    });
});
