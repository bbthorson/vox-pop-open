import React, { useState } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import type { PromptView, ProfileView } from 'shared/types/views';
import {
    DEFAULT_PROMPT_SORT,
    DEFAULT_PROMPT_STATUS,
    type PromptSortKey,
    type PromptStatusFilter,
} from 'shared/types/prompts';
import { PromptListPanel, isMineOrFollowed } from './PromptListPanel';
import { ActiveOrgProvider } from '../active-org';

function makePrompt(opts: {
    id: string;
    title?: string;
    status?: 'live' | 'archived';
    replyCount?: number;
    avgEngagementScore?: number | null;
    breakdown?: { positive: number; neutral: number; negative: number };
    lastReplyAt?: Date | null;
    createdAt?: Date;
}): PromptView {
    return {
        record: {
            id: opts.id,
            authorId: 'u-1',
            title: opts.title ?? `Prompt ${opts.id}`,
            status: opts.status ?? 'live',
            createdAt: opts.createdAt ?? new Date('2026-01-01'),
            audioUrl: 'https://example.com/a.mp3',
        },
        author: { id: 'u-1', handle: 'alice' } as unknown as ProfileView,
        replyCount: opts.replyCount ?? 0,
        lastReplyAt: opts.lastReplyAt ?? undefined,
        likeCount: 0,
        visibility: 'public',
        analytics: opts.avgEngagementScore !== undefined || opts.breakdown
            ? {
                views: 0,
                listens: 0,
                avgEngagementScore: opts.avgEngagementScore,
                sentimentBreakdown: opts.breakdown,
            }
            : undefined,
    } as unknown as PromptView;
}

/**
 * The panel's sort / status / search are controlled by `PromptsTab` now (it
 * mirrors them to the URL), so the tests drive them through a tiny stateful
 * host rather than reaching inside the component. Defaults match the tab's.
 */
function renderPanel(
    prompts: PromptView[],
    opts: {
        onSelectPrompt?: (id: string) => void;
        sortKey?: PromptSortKey;
        statusFilter?: PromptStatusFilter;
        query?: string;
        orgId?: string | null;
    } = {},
) {
    function Host() {
        const [query, setQuery] = useState(opts.query ?? '');
        const [sortKey, setSortKey] = useState<PromptSortKey>(opts.sortKey ?? DEFAULT_PROMPT_SORT);
        const [statusFilter, setStatusFilter] = useState<PromptStatusFilter>(
            opts.statusFilter ?? DEFAULT_PROMPT_STATUS,
        );
        return (
            <PromptListPanel
                prompts={prompts}
                selectedPromptId={null}
                onSelectPrompt={opts.onSelectPrompt ?? vi.fn()}
                query={query}
                onQueryChange={setQuery}
                sortKey={sortKey}
                onSortKeyChange={setSortKey}
                statusFilter={statusFilter}
                onStatusFilterChange={setStatusFilter}
            />
        );
    }
    return render(
        <ActiveOrgProvider orgId={opts.orgId ?? null}>
            <Host />
        </ActiveOrgProvider>,
    );
}

describe('PromptListPanel', () => {
    it('renders rows for each prompt with reply count and aggregate score', () => {
        const prompts = [
            makePrompt({ id: 'a', title: 'Alpha', replyCount: 3, avgEngagementScore: 7.4 }),
            makePrompt({ id: 'b', title: 'Beta', replyCount: 12, avgEngagementScore: 9.0 }),
        ];
        renderPanel(prompts);

        expect(screen.getByText('Alpha')).toBeDefined();
        expect(screen.getByText('Beta')).toBeDefined();
        // 7.4/10 and 9.0/10 — formatted to 1 decimal.
        expect(screen.getByText('7.4/10')).toBeDefined();
        expect(screen.getByText('9.0/10')).toBeDefined();
    });

    it('omits the engagement segment when avgEngagementScore is null (no enriched replies yet)', () => {
        const prompts = [makePrompt({ id: 'a', title: 'No Data', avgEngagementScore: null })];
        renderPanel(prompts);

        // The invariant: missing data must never render as "0/10", which would
        // imply a real bottom-of-range score. It's now expressed by dropping
        // the segment rather than substituting a bare em-dash, which read as a
        // rendering glitch next to the other metadata.
        expect(screen.queryByText('0.0/10')).toBeNull();
        expect(screen.queryByText('—')).toBeNull();
    });

    it('does not contradict itself when a prompt has replies but no resolvable lastReplyAt', () => {
        // The row that motivated this: replyCount > 0 with an absent/unparseable
        // lastReplyAt used to render "3 replies · No replies yet · —".
        const prompts = [
            makePrompt({ id: 'a', title: 'Contradiction', replyCount: 3, lastReplyAt: null }),
        ];
        renderPanel(prompts);

        expect(screen.getByText('3 replies')).toBeDefined();
        expect(screen.queryByText('No replies yet')).toBeNull();
        expect(screen.queryByText('—')).toBeNull();
    });

    it('collapses the zero-reply case to a single phrase', () => {
        const prompts = [makePrompt({ id: 'a', title: 'Fresh', replyCount: 0 })];
        renderPanel(prompts);

        // "0 replies · No replies yet" says the same thing twice.
        expect(screen.getByText('No replies yet')).toBeDefined();
        expect(screen.queryByText('0 replies')).toBeNull();
    });

    it('singularizes a one-reply count', () => {
        const prompts = [makePrompt({ id: 'a', title: 'Single', replyCount: 1 })];
        renderPanel(prompts);

        expect(screen.getByText('1 reply')).toBeDefined();
    });

    it('renders a sentiment bar with an aria label when at least one reply has been scored', () => {
        const prompts = [makePrompt({
            id: 'a',
            title: 'Mixed Mood',
            avgEngagementScore: 6.5,
            breakdown: { positive: 3, neutral: 1, negative: 2 },
        })];
        renderPanel(prompts);

        // Aria label is the accessible description — the visual bar is purely
        // decorative for sighted users so we assert against the label text.
        expect(screen.getByLabelText('Sentiment: 3 positive, 1 neutral, 2 negative')).toBeDefined();
    });

    // D8: the row reads without telling hues apart — a count per sentiment
    // beside the bar, and none for a sentiment with no replies.
    it('shows an inline legend of counts beside the bar, skipping zeros', () => {
        const prompts = [makePrompt({
            id: 'a',
            title: 'Mostly Happy',
            breakdown: { positive: 4, neutral: 0, negative: 1 },
        })];
        renderPanel(prompts);

        const readout = screen.getByLabelText('Sentiment: 4 positive, 0 neutral, 1 negative');
        expect(readout.textContent).toBe('41');
        expect(readout.querySelectorAll('svg')).toHaveLength(2);
    });

    it('hides the sentiment bar when no replies have been scored yet', () => {
        const prompts = [makePrompt({
            id: 'a',
            title: 'Empty',
            breakdown: { positive: 0, neutral: 0, negative: 0 },
        })];
        renderPanel(prompts);

        // Bar should not render — no visual or accessible label.
        expect(screen.queryByLabelText(/Sentiment:/)).toBeNull();
    });

    it('shows an Archived badge for archived prompts', () => {
        const prompts = [makePrompt({ id: 'a', title: 'Old', status: 'archived' })];
        // Explicit `all`: the default view is `live`, so an archived prompt is
        // filtered out entirely now rather than rendered dimmed among the rest.
        renderPanel(prompts, { statusFilter: 'all' });

        expect(screen.getByText('Archived')).toBeDefined();
    });

    it('filters by title via the search input (case-insensitive)', () => {
        const prompts = [
            makePrompt({ id: 'a', title: 'Apple pie recipe' }),
            makePrompt({ id: 'b', title: 'Banana bread' }),
        ];
        renderPanel(prompts);

        // Search collapses to a magnifier in the header's leading slot; the
        // field only exists once it is opened.
        fireEvent.click(screen.getByTestId('panel-search-open'));
        fireEvent.change(screen.getByLabelText('Search Prompts'), { target: { value: 'APPLE' } });

        expect(screen.getByText('Apple pie recipe')).toBeDefined();
        expect(screen.queryByText('Banana bread')).toBeNull();
    });

    it('calls onSelectPrompt when a row is clicked', () => {
        const onSelect = vi.fn();
        const prompts = [makePrompt({ id: 'a', title: 'Clickable' })];
        renderPanel(prompts, { onSelectPrompt: onSelect });

        fireEvent.click(screen.getByTestId('performance-row'));
        expect(onSelect).toHaveBeenCalledWith('a');
    });

    it('renders an empty state when there are no prompts', () => {
        renderPanel([]);

        expect(screen.getByText('No prompts yet')).toBeDefined();
    });

    describe('status filter', () => {
        const prompts = [
            makePrompt({ id: 'a', title: 'Still going', status: 'live' }),
            makePrompt({ id: 'b', title: 'Wrapped up', status: 'archived' }),
        ];

        it('shows only live prompts by default', () => {
            renderPanel(prompts);

            expect(screen.getByText('Still going')).toBeDefined();
            // Archived prompts used to render inline with no way to hide them.
            expect(screen.queryByText('Wrapped up')).toBeNull();
        });

        it('shows only archived prompts under the Archived view', () => {
            renderPanel(prompts, { statusFilter: 'archived' });

            expect(screen.getByText('Wrapped up')).toBeDefined();
            expect(screen.queryByText('Still going')).toBeNull();
        });

        it('shows both under All', () => {
            renderPanel(prompts, { statusFilter: 'all' });

            expect(screen.getByText('Still going')).toBeDefined();
            expect(screen.getByText('Wrapped up')).toBeDefined();
        });

        it('never shows a soft-deleted prompt, in any view', () => {
            const withDeleted = [
                makePrompt({ id: 'a', title: 'Visible' }),
                { ...makePrompt({ id: 'z', title: 'Tombstone' }), record: { ...makePrompt({ id: 'z', title: 'Tombstone' }).record, status: 'deleted' } } as PromptView,
            ];
            renderPanel(withDeleted, { statusFilter: 'all' });

            expect(screen.getByText('Visible')).toBeDefined();
            expect(screen.queryByText('Tombstone')).toBeNull();
        });

        it('explains an empty view rather than claiming there are no prompts', () => {
            renderPanel([makePrompt({ id: 'b', title: 'Wrapped up', status: 'archived' })]);

            // There IS a prompt — it is just not in this view, and the copy has
            // to name the control that will show it.
            expect(screen.queryByText('No prompts yet')).toBeNull();
            expect(screen.getByText('Nothing in this view')).toBeDefined();
        });
    });

    describe('search', () => {
        function search(term: string) {
            fireEvent.click(screen.getByTestId('panel-search-open'));
            fireEvent.change(screen.getByLabelText('Search Prompts'), { target: { value: term } });
        }

        it('matches the description, not just the title', () => {
            const prompts = [
                { ...makePrompt({ id: 'a', title: 'Untitled thoughts' }), record: { ...makePrompt({ id: 'a', title: 'Untitled thoughts' }).record, description: 'A question about sourdough' } } as PromptView,
                makePrompt({ id: 'b', title: 'Banana bread' }),
            ];
            renderPanel(prompts);
            search('sourdough');

            // Title-only search made the box quietly weaker than the one two
            // tabs over: the description is where the findable context lives.
            expect(screen.getByText('Untitled thoughts')).toBeDefined();
            expect(screen.queryByText('Banana bread')).toBeNull();
        });
    });

    describe('sort options', () => {
        it('offers the engagement sort now that the F4 rollup backs it', () => {
            renderPanel([makePrompt({ id: 'a', title: 'Anything' })]);

            fireEvent.click(screen.getByLabelText('Sort'));
            expect(screen.getAllByText('Highest engagement').length).toBeGreaterThan(0);
        });

        it('orders by engagement with unscored prompts last', () => {
            renderPanel(
                [
                    makePrompt({ id: 'a', title: 'Unscored one' }),
                    makePrompt({ id: 'b', title: 'Low scorer', avgEngagementScore: 3 }),
                    makePrompt({ id: 'c', title: 'High scorer', avgEngagementScore: 9 }),
                ],
                { sortKey: 'engagement' },
            );

            const rows = screen.getAllByTestId('performance-row').map((row) => row.textContent ?? '');
            expect(rows[0]).toContain('High scorer');
            expect(rows[1]).toContain('Low scorer');
            expect(rows[2]).toContain('Unscored one');
        });
    });

    describe('org prompts (specs/organizations.md § 3)', () => {
        const orgPrompts = () => [
            { ...makePrompt({ id: 'a', title: 'My own' }), viewerIsAuthor: true, following: false },
            { ...makePrompt({ id: 'b', title: 'Followed one' }), viewerIsAuthor: false, following: true },
            { ...makePrompt({ id: 'c', title: 'Teammate unfollowed' }), viewerIsAuthor: false, following: false },
        ];

        it('shows the viewer\'s own and followed prompts by default', () => {
            renderPanel(orgPrompts(), { orgId: 'org-1' });

            expect(screen.getByLabelText('Show')).toBeDefined();
            expect(screen.getByText('My own')).toBeDefined();
            expect(screen.getByText('Followed one')).toBeDefined();
            expect(screen.queryByText('Teammate unfollowed')).toBeNull();
        });

        it('points at the whole org when nothing is the viewer\'s own or followed', () => {
            renderPanel([orgPrompts()[2]], { orgId: 'org-1' });

            expect(screen.getByText(/Switch to All org prompts/)).toBeDefined();
        });

        it('offers no scope and filters nothing in the personal context', () => {
            renderPanel(orgPrompts());

            expect(screen.queryByLabelText('Show')).toBeNull();
            expect(screen.getByText('Teammate unfollowed')).toBeDefined();
        });

        it('counts a prompt as mine only when the viewer recorded or follows it', () => {
            const [mine, followed, other] = orgPrompts();
            expect([mine, followed, other].map(isMineOrFollowed)).toEqual([true, true, false]);
        });
    });
});
