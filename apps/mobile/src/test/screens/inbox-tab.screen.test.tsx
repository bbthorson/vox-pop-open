import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { InboxRow } from '@/db';
import { router } from '../expo-router-stub';
import InboxScreen from '../../../app/(tabs)/inbox';

/**
 * Inbox tab — the replies list: who said what, newest first, narrowed by view
 * and prompt, searchable, one tap to the reply detail.
 */

const state = vi.hoisted(() => ({
    rows: [] as unknown[],
    isLoading: false,
    isError: false,
    prompts: [] as unknown[],
    feedFilters: [] as unknown[],
    search: { isSearchMode: false, isSearching: false, isError: false, results: [] as unknown[] },
}));

vi.mock('@/hooks/use-inbox', () => ({
    useInboxFeed: (filters: unknown) => {
        state.feedFilters.push(filters);
        return {
            rows: state.rows,
            isLoading: state.isLoading,
            isError: state.isError,
            isFetching: false,
            isFetchingNextPage: false,
            refetch: vi.fn(),
            fetchNextPage: vi.fn(),
        };
    },
    useReplySearch: () => state.search,
    useMarkUnread: () => ({ mutate: vi.fn() }),
    useReplyStatus: () => ({ mutate: vi.fn() }),
}));
vi.mock('@/hooks/use-prompts', () => ({ usePrompts: () => ({ data: state.prompts }) }));
vi.mock('@/components/ReplyActionSheet', () => ({ ReplyActionSheet: () => null }));

function row(overrides: Partial<InboxRow> = {}): InboxRow {
    return {
        id: 'r1',
        prompt_id: 'p1',
        caller_uid: 'u1',
        caller_label: 'Ada',
        audio_url: null,
        duration_ms: 65_000,
        transcript: 'Loved the finale',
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

const lastFilters = () => state.feedFilters[state.feedFilters.length - 1];

beforeEach(() => {
    state.rows = [];
    state.isLoading = false;
    state.isError = false;
    state.prompts = [];
    state.feedFilters = [];
    state.search = { isSearchMode: false, isSearching: false, isError: false, results: [] };
});

describe('inbox tab', () => {
    it('lists each reply with the caller, a transcript preview and its duration', () => {
        state.rows = [row(), row({ id: 'r2', caller_label: 'Grace', transcript: null, summary: 'Wants a follow-up' })];
        render(<InboxScreen />);
        expect(screen.getByText('Ada')).toBeTruthy();
        expect(screen.getByText('Loved the finale')).toBeTruthy();
        // Both rows carry the same duration.
        expect(screen.getAllByText('1:05')).toHaveLength(2);
        // The AI summary is preferred over the raw transcript.
        expect(screen.getByText('Wants a follow-up')).toBeTruthy();
    });

    it('falls back to the caller uid, then "Unknown caller"', () => {
        state.rows = [
            row({ id: 'r1', caller_label: null, caller_uid: 'did:plc:xyz' }),
            row({ id: 'r2', caller_label: null, caller_uid: null }),
        ];
        render(<InboxScreen />);
        expect(screen.getByText('did:plc:xyz')).toBeTruthy();
        expect(screen.getByText('Unknown caller')).toBeTruthy();
    });

    it('opens the reply detail when a row is tapped', () => {
        state.rows = [row()];
        render(<InboxScreen />);
        fireEvent.click(screen.getByTestId('inbox-row-r1'));
        expect(router.push).toHaveBeenCalledWith('/replies/r1');
    });

    it('starts on the live view with every prompt', () => {
        render(<InboxScreen />);
        expect(lastFilters()).toEqual({ view: 'live', promptId: null });
    });

    it('shows the prompt filter only for an account with two or more prompts', () => {
        state.prompts = [{ id: 'p1', title: 'One' }];
        const { unmount } = render(<InboxScreen />);
        expect(screen.queryByTestId('reply-prompt-select')).toBeNull();
        unmount();

        state.prompts = [
            { id: 'p1', title: 'One' },
            { id: 'p2', title: 'Two' },
        ];
        render(<InboxScreen />);
        expect(screen.getByTestId('reply-prompt-select')).toBeTruthy();
    });

    it('narrows the feed to a prompt when one is picked', () => {
        state.prompts = [
            { id: 'p1', title: 'One' },
            { id: 'p2', title: 'Two' },
        ];
        render(<InboxScreen />);
        fireEvent.click(screen.getByTestId('reply-prompt-select'));
        fireEvent.click(screen.getByText('Two'));
        expect(lastFilters()).toEqual({ view: 'live', promptId: 'p2' });
    });

    it('explains an empty inbox', () => {
        render(<InboxScreen />);
        expect(screen.getByText(/Missed calls that divert to Vox Pop show up here/)).toBeTruthy();
    });

    it('offers a retry when the first load failed with nothing cached', () => {
        state.isError = true;
        render(<InboxScreen />);
        expect(screen.getByText('Try again')).toBeTruthy();
    });

    it('keeps cached rows on screen and says so when a refresh fails', () => {
        state.rows = [row()];
        state.isError = true;
        render(<InboxScreen />);
        expect(screen.getByText('Ada')).toBeTruthy();
        expect(screen.getByText(/Showing saved voicemails/)).toBeTruthy();
    });

    it('swaps the feed for search results while a query is active', () => {
        state.rows = [row({ caller_label: 'Ada' })];
        state.search = {
            isSearchMode: true,
            isSearching: false,
            isError: false,
            results: [row({ id: 'r9', caller_label: 'Grace' })],
        };
        render(<InboxScreen />);
        expect(screen.getByText('Grace')).toBeTruthy();
        expect(screen.queryByText('Ada')).toBeNull();
        expect(screen.getByTestId('reply-search-scope').textContent).toMatch(/1 result/);
    });

    it('shows a skeleton, not the empty state, on a cold open', () => {
        state.isLoading = true;
        render(<InboxScreen />);
        expect(screen.queryByText(/Missed calls that divert/)).toBeNull();
    });
});
