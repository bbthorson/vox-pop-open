'use client';

import React, { useMemo, useState } from 'react';
import type { PromptView } from 'shared/types';
import { cn } from '@/lib/utils';
import { Input } from '@/components/ui/input';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/EmptyState';
import { BarChart3, Search } from 'lucide-react';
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
            <div className="px-4 py-3 border-b border-border space-y-2">
                <div className="text-sm font-semibold">Performance</div>
                <div className="flex items-center gap-2">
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
                    <Select value={sortKey} onValueChange={(v) => setSortKey(v as SortKey)}>
                        <SelectTrigger className="h-8 w-[170px]" aria-label="Sort by">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            {SORT_OPTIONS.map(opt => (
                                <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                </div>
            </div>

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
                    <ul className="divide-y divide-border">
                        {sortedFiltered.map(p => (
                            <PromptRow
                                key={p.record.id}
                                prompt={p}
                                isSelected={p.record.id === selectedPromptId}
                                onSelect={() => onSelectPrompt(p.record.id)}
                            />
                        ))}
                    </ul>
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

    return (
        <li
            className={cn(
                'px-4 py-3 cursor-pointer hover:bg-muted/40 transition-colors',
                isSelected && 'bg-muted/60',
            )}
            onClick={onSelect}
            data-testid="performance-row"
        >
            <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                        <h3 className="text-sm font-medium truncate">{prompt.record.title || '(untitled)'}</h3>
                        {status === 'archived' && (
                            <Badge variant="secondary" className="text-xs flex-shrink-0">Archived</Badge>
                        )}
                    </div>
                    <div className="mt-1 flex items-center gap-3 text-xs text-muted-foreground">
                        <span>{replyCount} {replyCount === 1 ? 'reply' : 'replies'}</span>
                        <span aria-hidden="true">·</span>
                        <span>{formatRelative(lastReply)}</span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums" title="Average engagement score (1-10)">
                            {avgScore != null ? `${avgScore.toFixed(1)}/10` : '—'}
                        </span>
                    </div>
                    {breakdown && (breakdown.positive + breakdown.neutral + breakdown.negative > 0) && (
                        <div className="mt-1.5">
                            <SentimentBar breakdown={breakdown} />
                        </div>
                    )}
                </div>
                <div onClick={(e) => e.stopPropagation()} className="flex-shrink-0">
                    <PromptActionMenu prompt={prompt} />
                </div>
            </div>
        </li>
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

function tsMs(v: unknown): number {
    if (!v) return 0;
    if (v instanceof Date) {
        const t = v.getTime();
        return Number.isFinite(t) ? t : 0;
    }
    if (typeof v === 'string') {
        const t = new Date(v).getTime();
        // Invalid date strings yield NaN; treat as "no timestamp" so the sort
        // comparator stays a total order (NaN propagates and breaks sort
        // stability silently).
        return Number.isFinite(t) ? t : 0;
    }
    // Firestore Timestamp serialized shapes
    if (typeof v === 'object') {
        const t = v as { seconds?: number; _seconds?: number; toMillis?: () => number; toDate?: () => Date };
        if (typeof t.toMillis === 'function') return t.toMillis();
        if (typeof t.toDate === 'function') return t.toDate().getTime();
        if (typeof t.seconds === 'number') return t.seconds * 1000;
        if (typeof t._seconds === 'number') return t._seconds * 1000;
    }
    return 0;
}

function formatRelative(v: unknown): string {
    const ms = tsMs(v);
    if (!ms) return 'No replies yet';
    const diffMs = Date.now() - ms;
    const minutes = Math.floor(diffMs / 60000);
    if (minutes < 1) return 'just now';
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    if (days < 7) return `${days}d ago`;
    const weeks = Math.floor(days / 7);
    if (weeks < 4) return `${weeks}w ago`;
    const months = Math.floor(days / 30);
    if (months < 12) return `${months}mo ago`;
    return `${Math.floor(days / 365)}y ago`;
}
