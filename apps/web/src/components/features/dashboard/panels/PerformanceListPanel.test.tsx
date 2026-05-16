import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import type { PromptView, ProfileView } from 'shared/types';
import { PerformanceListPanel } from './PerformanceListPanel';

vi.mock('@/lib/firebase/client', () => ({
    app: undefined,
    auth: { onAuthStateChanged: vi.fn(), currentUser: null },
    db: {},
}));

vi.mock('@/components/auth/FirebaseAuthProvider', () => ({
    useAuth: () => ({ user: { uid: 'u' }, authenticatedApi: { get: vi.fn(), post: vi.fn(), patch: vi.fn() }, loading: false }),
}));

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

describe('PerformanceListPanel', () => {
    it('renders rows for each prompt with reply count and aggregate score', () => {
        const prompts = [
            makePrompt({ id: 'a', title: 'Alpha', replyCount: 3, avgEngagementScore: 7.4 }),
            makePrompt({ id: 'b', title: 'Beta', replyCount: 12, avgEngagementScore: 9.0 }),
        ];
        render(<PerformanceListPanel prompts={prompts} selectedPromptId={null} onSelectPrompt={vi.fn()} />);

        expect(screen.getByText('Alpha')).toBeDefined();
        expect(screen.getByText('Beta')).toBeDefined();
        // 7.4/10 and 9.0/10 — formatted to 1 decimal.
        expect(screen.getByText('7.4/10')).toBeDefined();
        expect(screen.getByText('9.0/10')).toBeDefined();
    });

    it('renders em-dash for engagement when avgEngagementScore is null (no enriched replies yet)', () => {
        const prompts = [makePrompt({ id: 'a', title: 'No Data', avgEngagementScore: null })];
        render(<PerformanceListPanel prompts={prompts} selectedPromptId={null} onSelectPrompt={vi.fn()} />);

        // null reads as "no data" — em-dash, not "0/10" which would imply
        // a bottom-of-range score.
        expect(screen.getByText('—')).toBeDefined();
    });

    it('renders a sentiment bar with an aria label when at least one reply has been scored', () => {
        const prompts = [makePrompt({
            id: 'a',
            title: 'Mixed Mood',
            avgEngagementScore: 6.5,
            breakdown: { positive: 3, neutral: 1, negative: 2 },
        })];
        render(<PerformanceListPanel prompts={prompts} selectedPromptId={null} onSelectPrompt={vi.fn()} />);

        // Aria label is the accessible description — the visual bar is purely
        // decorative for sighted users so we assert against the label text.
        expect(screen.getByLabelText('Sentiment: 3 positive, 1 neutral, 2 negative')).toBeDefined();
    });

    it('hides the sentiment bar when no replies have been scored yet', () => {
        const prompts = [makePrompt({
            id: 'a',
            title: 'Empty',
            breakdown: { positive: 0, neutral: 0, negative: 0 },
        })];
        render(<PerformanceListPanel prompts={prompts} selectedPromptId={null} onSelectPrompt={vi.fn()} />);

        // Bar should not render — no visual or accessible label.
        expect(screen.queryByLabelText(/Sentiment:/)).toBeNull();
    });

    it('shows an Archived badge for archived prompts', () => {
        const prompts = [makePrompt({ id: 'a', title: 'Old', status: 'archived' })];
        render(<PerformanceListPanel prompts={prompts} selectedPromptId={null} onSelectPrompt={vi.fn()} />);

        expect(screen.getByText('Archived')).toBeDefined();
    });

    it('filters by title via the search input (case-insensitive)', () => {
        const prompts = [
            makePrompt({ id: 'a', title: 'Apple pie recipe' }),
            makePrompt({ id: 'b', title: 'Banana bread' }),
        ];
        render(<PerformanceListPanel prompts={prompts} selectedPromptId={null} onSelectPrompt={vi.fn()} />);

        fireEvent.change(screen.getByLabelText('Search prompts'), { target: { value: 'APPLE' } });

        expect(screen.getByText('Apple pie recipe')).toBeDefined();
        expect(screen.queryByText('Banana bread')).toBeNull();
    });

    it('calls onSelectPrompt when a row is clicked', () => {
        const onSelect = vi.fn();
        const prompts = [makePrompt({ id: 'a', title: 'Clickable' })];
        render(<PerformanceListPanel prompts={prompts} selectedPromptId={null} onSelectPrompt={onSelect} />);

        fireEvent.click(screen.getByTestId('performance-row'));
        expect(onSelect).toHaveBeenCalledWith('a');
    });

    it('renders an empty state when there are no prompts', () => {
        render(<PerformanceListPanel prompts={[]} selectedPromptId={null} onSelectPrompt={vi.fn()} />);

        expect(screen.getByText('No prompts yet')).toBeDefined();
    });
});
