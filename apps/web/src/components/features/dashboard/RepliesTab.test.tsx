import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { PromptView } from 'shared/types/views';
import { DashboardTabProvider } from '@/contexts/DashboardTabContext';
import { RepliesTab } from './RepliesTab';

vi.mock('@vox-pop/web-auth/components/auth/use-authenticated-api', () => ({
    useAuthenticatedApi: () => ({ getData: vi.fn(), patchData: vi.fn(), postData: vi.fn() }),
}));

// Data hooks are not under test here — this file is about what RepliesTab
// writes to the URL and reads back off it.
// Records every filter object the feed hook is called with, so a test can
// assert what the tab actually ASKED the API for — the empty-inbox bug was
// invisible in the rendered output (an empty feed looks like an empty feed).
const feedFilterCalls: Array<{ promptId?: string | null }> = [];
vi.mock('@/hooks/use-reply-feed', () => ({
    useReplyFeed: (filters: { promptId?: string | null }) => {
        feedFilterCalls.push(filters);
        return {
            replies: [],
            isLoading: false,
            isError: false,
            refetch: vi.fn(),
            isFetchingNextPage: false,
            hasNextPage: false,
            fetchNextPage: vi.fn(),
        };
    },
}));

/** The `promptId` the feed hook was most recently asked to filter on. */
const lastFeedPromptId = () =>
    feedFilterCalls[feedFilterCalls.length - 1]?.promptId ?? null;
vi.mock('@/hooks/use-reply-search', () => ({
    useReplySearch: () => ({ searchResults: [], isSearching: false, isSearchMode: false }),
}));
vi.mock('@/hooks/use-reply-read', () => ({
    useReplyRead: () => ({ markRead: vi.fn() }),
    useClearUnreadBadgeWhileViewing: vi.fn(),
}));
vi.mock('@/hooks/use-reply-status', () => ({
    useReplyStatusMutation: () => ({ mutate: vi.fn() }),
}));

// The real panel renders a Radix Select for filters, which jsdom can't drive.
// Swap it for a probe that surfaces the two callbacks this test cares about.
vi.mock('./panels/ReplyFeedPanel', () => ({
    ReplyFeedPanel: ({
        searchQuery,
        onSearchQueryChange,
        filters,
        onChangeFilters,
    }: {
        searchQuery: string;
        onSearchQueryChange: (q: string) => void;
        filters: { status: string };
        onChangeFilters: (f: unknown) => void;
    }) => (
        <div>
            <input
                data-testid="search-input"
                value={searchQuery}
                onChange={(e) => onSearchQueryChange(e.target.value)}
            />
            <button
                data-testid="filter-archived"
                onClick={() => onChangeFilters({ ...filters, status: 'archived' })}
            >
                archived
            </button>
        </div>
    ),
}));
vi.mock('./panels/ReplyDetailPanel', () => ({
    ReplyDetailPanel: () => <div data-testid="detail" />,
}));

function makePrompts(): PromptView[] {
    return [];
}

function renderTab(
    props: { initialSearchQuery?: string; initialPromptId?: string | null } = {},
    resetNonce = 0,
) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const ui = (nonce: number) => (
        <QueryClientProvider client={queryClient}>
            <DashboardTabProvider value={{ activeTab: 'inbox', switchTab: vi.fn(), resetNonce: nonce, openInDashboard: vi.fn() }}>
                <RepliesTab initialPrompts={makePrompts()} {...props} />
            </DashboardTabProvider>
        </QueryClientProvider>
    );
    const utils = render(ui(resetNonce));
    return { ...utils, rerenderWithNonce: (n: number) => utils.rerender(ui(n)) };
}

const searchInput = () => screen.getByTestId('search-input') as HTMLInputElement;
const q = () => new URLSearchParams(window.location.search).get('q');

describe('RepliesTab URL coherence', () => {
    beforeEach(() => {
        window.history.replaceState(null, '', '/?tab=inbox');
    });

    // R7: `searchQuery` was local component state that never reached the URL,
    // so a search view couldn't be shared, bookmarked, or survive a refresh.
    describe('search state is mirrored to the URL (R7)', () => {
        it('seeds the box from a server-passed ?q=', () => {
            renderTab({ initialSearchQuery: 'voicemail' });
            expect(searchInput().value).toBe('voicemail');
        });

        it('writes the query to ?q= as it is typed', () => {
            renderTab();
            fireEvent.change(searchInput(), { target: { value: 'refund' } });
            expect(q()).toBe('refund');
        });

        it('drops ?q= entirely when the box is cleared', () => {
            renderTab();
            // Type first, so this asserts a transition rather than passing
            // vacuously against a URL that never had `q` on it.
            fireEvent.change(searchInput(), { target: { value: 'refund' } });
            expect(q()).toBe('refund');

            fireEvent.change(searchInput(), { target: { value: '' } });
            expect(q()).toBeNull();
        });

        // Deliberately replaceState, not push: a push per keystroke would bury
        // the previous real view under a dozen entries and make Back useless.
        it('does not add a history entry per keystroke', () => {
            renderTab();
            const before = window.history.length;

            fireEvent.change(searchInput(), { target: { value: 'r' } });
            fireEvent.change(searchInput(), { target: { value: 're' } });
            fireEvent.change(searchInput(), { target: { value: 'ref' } });

            expect(q()).toBe('ref');
            expect(window.history.length).toBe(before);
        });
    });

    // R7's second half: tapping the Replies tab to "get back to my inbox"
    // returned a filtered list with the search box still populated, because the
    // reset cleared selection and scroll but not the query.
    it('clears the search box on a tab-tap reset (R7)', () => {
        const { rerenderWithNonce } = renderTab({ initialSearchQuery: 'refund' });
        expect(searchInput().value).toBe('refund');

        // `switchTab` bumps the nonce; RepliesTab's reset effect observes it.
        rerenderWithNonce(1);

        expect(searchInput().value).toBe('');
    });

    // The post-publish empty-inbox bug. `?promptId=` is the Prompts tab's
    // SELECTION, but this tab (mounted the whole time, just hidden) reads the
    // same param as its prompt FILTER. Creating a prompt lands on
    // `/?tab=prompts&promptId=<new>&share=1`, so the Inbox came up silently
    // pinned to a prompt that by definition has no replies yet — tapping Inbox
    // showed an empty feed and every real reply looked lost.
    describe('the prompt filter is not inherited from the Prompts tab selection', () => {
        it('seeds the filter from a server-passed promptId (the deep-link case)', () => {
            renderTab({ initialPromptId: 'p-new' });
            // Deep-linking `/?tab=inbox&promptId=p-new` IS a legitimate filtered
            // inbox view, so the seed itself is correct and must be preserved.
            expect(lastFeedPromptId()).toBe('p-new');
        });

        it('drops the inherited prompt filter on a tab-tap reset', () => {
            const { rerenderWithNonce } = renderTab({ initialPromptId: 'p-new' });
            expect(lastFeedPromptId()).toBe('p-new');

            // Tapping Inbox after publishing: `switchTab` strips `?promptId=`
            // from the URL and bumps the nonce. The feed must follow, or it
            // keeps querying for the brand-new prompt's (empty) replies.
            rerenderWithNonce(1);

            expect(lastFeedPromptId()).toBeNull();
        });
    });

    // R8: filter writes used to be replaceState, so no two history entries
    // could ever differ by a filter — which is why the popstate listener below
    // ran on every Back and always found nothing to restore.
    it('pushes a history entry when a filter changes (R8)', () => {
        renderTab();
        const before = window.history.length;

        fireEvent.click(screen.getByTestId('filter-archived'));

        expect(new URLSearchParams(window.location.search).get('status')).toBe('archived');
        expect(window.history.length).toBe(before + 1);
    });

    describe('browser back/forward restores the view', () => {
        it('restores the search box from the URL on popstate', () => {
            renderTab({ initialSearchQuery: 'refund' });

            // jsdom doesn't traverse history; put the URL where a Back would
            // land and fire the event the browser would fire.
            window.history.replaceState(null, '', '/?tab=inbox&q=earlier');
            act(() => {
                fireEvent.popState(window);
            });

            expect(searchInput().value).toBe('earlier');
        });

        it('clears the search box when stepping back to a query-less entry', () => {
            renderTab({ initialSearchQuery: 'refund' });

            window.history.replaceState(null, '', '/?tab=inbox');
            act(() => {
                fireEvent.popState(window);
            });

            expect(searchInput().value).toBe('');
        });
    });
});
