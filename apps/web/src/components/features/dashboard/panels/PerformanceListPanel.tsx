'use client';

import React, { useMemo, useState } from 'react';
import type { PromptView } from 'shared/types';
import { Input } from '@/components/ui/input';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { EmptyState } from '@/components/ui/EmptyState';
import { BarChart3, Search } from 'lucide-react';
import { PanelHeader } from '@/components/layout/PanelHeader';
import { PanelControls } from '@/components/layout/PanelControls';
import { DashboardListRow } from '@/components/layout/DashboardListRow';
import { tsMs, formatRelative } from '@/lib/utils/format-relative';
import { PromptActionMenu } from '../PromptActionMenu';

type SortKey = 'lastReply' | 'created' | 'replies' | 'engagement';

interface PerformanceListPanelProps {
    prompts: PromptView[];
    selectedPromptId: string | null;
    onSelectPrompt: (promptId: string) => void;
}

const SORT_OPTIONS: { value: SortKey; label: string }[] = [
    { value: 'lastReply', label: 'Recent activity' },
    { value: 'created', label: 'Newest' },
    { value: 'replies', label: 'Most replies' },
    { value: 'engagement', label: 'Highest engagement' },
];

/**
 * Compact prompt rows for the Performance tab list pane. All data comes
 * from already-fetched `PromptView`s — sorting + searching is client-side
 * against `prompts`.
 */
export function PerformanceListPanel({ prompts, selectedPromptId, onSelectPrompt }: PerformanceListPanelProps) {
    const [query, setQuery] = useState('');
    const [sortKey, setSortKey] = useState<SortKey>('lastReply');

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

    return (
        <div className="flex flex-col h-full">
            <PanelHeader title="Performance" />
            <PanelControls>
                <div className="relative flex-1">
                    <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
                    <Input
                        placeholder="Search prompts…"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        className="pl-7 h-8"
                        aria-label="Search prompts"
                    />
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                    <label htmlFor="performance-sort-select" className="text-xs text-muted-foreground select-none">Sort</label>
                    <Select value={sortKey} onValueChange={(v) => setSortKey(v as SortKey)}>
                        <SelectTrigger id="performance-sort-select" className="h-8 w-40" aria-label="Sort by">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            {SORT_OPTIONS.map(opt => (
                                <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                </div>
            </PanelControls>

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

