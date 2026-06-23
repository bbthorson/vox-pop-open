'use client';

import React, { useMemo, useState } from 'react';
import type { PromptView } from 'shared/types/views';
import { StatusBadge } from '@vox-pop/ui/components/ui/StatusBadge';
import { EmptyState } from '@vox-pop/ui/components/ui/EmptyState';
import { BarChart3, AlertCircle } from 'lucide-react';
import { PanelHeader } from '@/components/layout/PanelHeader';
import { ListControls } from '@/components/layout/ListControls';
import { PERFORMANCE_SORT_OPTIONS, type PerformanceSortKey } from '@/config/dashboard-controls';
import { DashboardListRow } from '@/components/layout/DashboardListRow';
import { tsMs, formatRelative } from '@vox-pop/ui/lib/utils/format-relative';
import { PromptActionMenu } from '../PromptActionMenu';

interface PerformanceListPanelProps {
    prompts: PromptView[];
    selectedPromptId: string | null;
    onSelectPrompt: (promptId: string) => void;
    /** True when the prompts query failed — rendered distinctly from empty. */
    isError?: boolean;
    /** Retry handler for the error state. */
    onRetry?: () => void;
}

/**
 * Compact prompt rows for the Performance tab list pane. All data comes
 * from already-fetched `PromptView`s — sorting + searching is client-side
 * against `prompts`.
 */
export function PerformanceListPanel({ prompts, selectedPromptId, onSelectPrompt, isError, onRetry }: PerformanceListPanelProps) {
    const [query, setQuery] = useState('');
    const [sortKey, setSortKey] = useState<PerformanceSortKey>('lastReply');

    const sortedFiltered = useMemo(() => {
        const q = query.trim().toLowerCase();
        const filtered = q
            ? prompts.filter(p => p.record.title?.toLowerCase().includes(q))
            : prompts;
        const sorted = [...filtered].sort((a, b) => {
            switch (sortKey) {
                case 'replies':
                    return (b.replyCount ?? 0) - (a.replyCount ?? 0);
                case 'engagement':
                    return (b.analytics?.avgEngagementScore ?? -1) - (a.analytics?.avgEngagementScore ?? -1);
                case 'lastReply':
                    return tsMs(b.lastReplyAt) - tsMs(a.lastReplyAt);
                case 'created':
                default:
                    return tsMs(b.record.createdAt) - tsMs(a.record.createdAt);
            }
        });
        return sorted;
    }, [prompts, query, sortKey]);

    // No prompts at all → a clean empty state with no search/sort affordances
    // (nothing to search or order). Mirrors PeopleListPanel's no-data branch.
    // The filtered-to-empty case below keeps the controls so the user can clear
    // their query.
    if (prompts.length === 0) {
        return (
            <div className="flex flex-col h-full">
                <PanelHeader title="Prompts" />
                <div className="flex-1 flex items-center justify-center p-6">
                    {isError ? (
                        <EmptyState
                            icon={AlertCircle}
                            title="Couldn't load prompts"
                            description="Something went wrong loading your prompts."
                            {...(onRetry ? { action: { label: 'Try again', onClick: onRetry } } : {})}
                        />
                    ) : (
                        <EmptyState
                            icon={BarChart3}
                            title="No prompts yet"
                            description="Create your first prompt to see performance data."
                        />
                    )}
                </div>
            </div>
        );
    }

    return (
        <div className="flex flex-col h-full">
            <PanelHeader
                title="Prompts"
                search={{
                    value: query,
                    onChange: setQuery,
                    placeholder: 'Search prompts…',
                    ariaLabel: 'Search prompts',
                }}
            />
            <ListControls
                sort={{
                    id: 'performance-sort-select',
                    label: 'Sort',
                    value: sortKey,
                    onChange: (v) => setSortKey(v as PerformanceSortKey),
                    options: PERFORMANCE_SORT_OPTIONS,
                }}
            />

            <div className="flex-1 overflow-y-auto">
                {sortedFiltered.length === 0 ? (
                    <div className="h-full flex items-center justify-center p-6">
                        <EmptyState
                            icon={BarChart3}
                            title={query ? 'No matches' : 'No prompts yet'}
                            description={query ? 'Try a different search.' : 'Create your first prompt to see performance data.'}
                        />
                    </div>
                ) : (
                    <div>
                        {sortedFiltered.map(p => (
                            <PromptRow
                                key={p.record.id}
                                prompt={p}
                                isSelected={p.record.id === selectedPromptId}
                                onSelect={() => onSelectPrompt(p.record.id)}
                            />
                        ))}
                    </div>
                )}
            </div>
        </div>
    );
}

interface PromptRowProps {
    prompt: PromptView;
    isSelected: boolean;
    onSelect: () => void;
}

function PromptRow({ prompt, isSelected, onSelect }: PromptRowProps) {
    const status = prompt.record.status;
    const replyCount = prompt.replyCount ?? 0;
    const avgScore = prompt.analytics?.avgEngagementScore;
    const breakdown = prompt.analytics?.sentimentBreakdown;
    const lastReply = prompt.lastReplyAt;
    const hasSentiment = !!breakdown && (breakdown.positive + breakdown.neutral + breakdown.negative > 0);

    return (
        <DashboardListRow
            isSelected={isSelected}
            onSelect={onSelect}
            emphasis={status === 'archived' ? 'subtle' : 'default'}
            testId="performance-row"
            title={prompt.record.title || '(untitled)'}
            titleBadges={status === 'archived' ? <StatusBadge status="archived" /> : undefined}
            metaLine={
                <span className="flex items-center gap-3">
                    <span>{replyCount} {replyCount === 1 ? 'reply' : 'replies'}</span>
                    <span aria-hidden="true">·</span>
                    <span>{formatRelative(lastReply) ?? 'No replies yet'}</span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums" title="Average engagement score (1-10)">
                        {avgScore != null ? `${avgScore.toFixed(1)}/10` : '—'}
                    </span>
                </span>
            }
            extraRow={hasSentiment ? <SentimentBar breakdown={breakdown!} /> : undefined}
            rightSlot={
                <div onClick={(e) => e.stopPropagation()}>
                    <PromptActionMenu prompt={prompt} />
                </div>
            }
        />
    );
}

interface SentimentBarProps {
    breakdown: { positive: number; neutral: number; negative: number };
}

function SentimentBar({ breakdown }: SentimentBarProps) {
    const total = breakdown.positive + breakdown.neutral + breakdown.negative;
    if (total === 0) return null;
    const pct = (n: number) => (n / total) * 100;
    return (
        <div
            className="flex h-1 w-full overflow-hidden rounded-full bg-muted"
            role="img"
            aria-label={`Sentiment: ${breakdown.positive} positive, ${breakdown.neutral} neutral, ${breakdown.negative} negative`}
        >
            {breakdown.positive > 0 && <div className="bg-emerald-500" style={{ width: `${pct(breakdown.positive)}%` }} />}
            {breakdown.neutral > 0 && <div className="bg-amber-400" style={{ width: `${pct(breakdown.neutral)}%` }} />}
            {breakdown.negative > 0 && <div className="bg-rose-500" style={{ width: `${pct(breakdown.negative)}%` }} />}
        </div>
    );
}

