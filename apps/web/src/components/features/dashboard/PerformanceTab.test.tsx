import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { PromptView, ProfileView } from 'shared/types';
import { PerformanceTab } from './PerformanceTab';

// Firebase client init runs at module load on some imports below; stub it.
vi.mock('@/lib/firebase/client', () => ({
    app: undefined,
    auth: { onAuthStateChanged: vi.fn(), currentUser: null },
    db: {},
}));

// Mock useAuth — PerformanceTab itself no longer reads the profile while
// gating is centralised pre-beta, but useDashboardData (via descendants)
// still pulls authenticatedApi out of context.
vi.mock('@/components/auth/FirebaseAuthProvider', () => ({
    useAuth: () => ({
        user: { uid: 'viewer-1' },
        loading: false,
        authenticatedApi: {
            get: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
            getData: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
            post: vi.fn(),
            patch: vi.fn(),
            patchData: vi.fn(),
        },
    }),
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
});
