import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { PromptView, ProfileView } from 'shared/types/views';
import { PerformanceTab } from './PerformanceTab';

// Firebase client init runs at module load on some imports below; stub it.
vi.mock('@vox-pop/web-auth/lib/firebase/client', () => ({
    app: undefined,
    auth: { onAuthStateChanged: vi.fn(), currentUser: null },
    db: {},
}));

function makePrompts(): PromptView[] {
    return [{
        record: {
            id: 'p-1',
            authorId: 'viewer-1',
            title: 'Prompt One',
            status: 'live',
            createdAt: new Date('2026-01-01'),
            audioUrl: 'https://example.com/a.mp3',
        },
        author: { id: 'viewer-1', handle: 'alice' } as unknown as ProfileView,
        replyCount: 5,
        likeCount: 0,
        visibility: 'public',
        analytics: {
            views: 0,
            listens: 0,
            avgEngagementScore: 7.2,
            sentimentBreakdown: { positive: 3, neutral: 1, negative: 1 },
        },
    } as unknown as PromptView];
}

/** A prompt that is NOT in `makePrompts()` — reachable only via the deep-link fetch. */
function makeDeepLinkedPrompt(): PromptView {
    return {
        record: {
            id: 'p-new',
            authorId: 'viewer-1',
            title: 'Brand New Prompt',
            status: 'live',
            createdAt: new Date('2026-02-01'),
        },
        author: { id: 'viewer-1', handle: 'alice' } as unknown as ProfileView,
        replyCount: 0,
        likeCount: 0,
        visibility: 'public',
    } as unknown as PromptView;
}

function Wrapper({ children }: { children: React.ReactNode }) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

describe('PerformanceTab', () => {
    it('renders the 2-pane list + detail layout with prompts from initialPrompts', async () => {
        render(<PerformanceTab initialPrompts={makePrompts()} />, { wrapper: Wrapper });

        // List pane renders the prompt + search control.
        expect(await screen.findByText('Prompt One')).toBeDefined();
        expect(screen.getByLabelText('Search prompts')).toBeDefined();
    });

    it('shows the post-publish share callout for the prompt carrying ?share=1', async () => {
        window.history.replaceState(null, '', '/?tab=prompts&promptId=p-1&share=1');

        render(
            <PerformanceTab initialPrompts={makePrompts()} activePromptId="p-1" justPublished />,
            { wrapper: Wrapper },
        );

        expect(await screen.findByTestId('prompt-published-share-callout')).toBeDefined();

        // `share` is one-shot: React holds it from mount on, so the param comes
        // straight back off the URL. Otherwise a refresh (or a copied address
        // bar) would re-suggest sharing a long-published prompt. `promptId`
        // survives — that one IS durable view state.
        const params = new URLSearchParams(window.location.search);
        expect(params.has('share')).toBe(false);
        expect(params.get('promptId')).toBe('p-1');
    });

    // The just-published prompt can miss the list read it races — and that's the
    // one moment the detail pane MUST render, because it carries the callout.
    // `useDashboardData` already fetches a deep-linked prompt that isn't in the
    // list; this tab used to discard it and render "Select a prompt" anyway.
    it('renders the detail pane from the deep-link fetch when the prompt is missing from the list', async () => {
        window.history.replaceState(null, '', '/?tab=prompts&promptId=p-new&share=1');

        // Seed the same cache key `useDashboardData`'s deep-link query uses —
        // this is what `(dashboard)/page.tsx` hydrates server-side.
        const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        queryClient.setQueryData(['prompt', 'p-new'], makeDeepLinkedPrompt());

        render(
            <QueryClientProvider client={queryClient}>
                <PerformanceTab
                    initialPrompts={makePrompts()}
                    activePromptId="p-new"
                    justPublished
                />
            </QueryClientProvider>,
        );

        // `p-new` is deliberately absent from makePrompts().
        expect(await screen.findByRole('heading', { name: 'Brand New Prompt' })).toBeDefined();
        expect(screen.getByTestId('prompt-published-share-callout')).toBeDefined();
    });

    it('leaves the callout off when the prompt was not just published', async () => {
        window.history.replaceState(null, '', '/?tab=prompts&promptId=p-1');

        render(
            <PerformanceTab initialPrompts={makePrompts()} activePromptId="p-1" />,
            { wrapper: Wrapper },
        );

        // The detail pane is open on p-1 (its own <h2>, distinct from the list
        // row's label) — so the callout's absence is a real assertion.
        expect(await screen.findByRole('heading', { name: 'Prompt One' })).toBeDefined();
        expect(screen.queryByTestId('prompt-published-share-callout')).toBeNull();
    });
});
