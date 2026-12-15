'use client';

import React, { useMemo, useState } from 'react';
import type { PromptView } from 'shared/types/views';
import { StatusBadge } from '@vox-pop/ui/components/ui/StatusBadge';
import { EmptyState } from '@vox-pop/ui/components/ui/EmptyState';
import { BarChart3, AlertCircle, Frown, Meh, Smile } from 'lucide-react';
import { PanelHeader } from '@/components/layout/PanelHeader';
import { PanelFilter } from '@/components/layout/PanelFilter';
import { PanelSearch } from '@/components/layout/PanelSearch';
import {
    PROMPT_SORT_OPTIONS,
    PROMPT_STATUS_OPTIONS,
    type PromptSortKey,
    type PromptStatusFilter,
} from '@/config/dashboard-controls';
import { comparePromptsBy, matchesPromptQuery, matchesPromptStatus } from 'shared/types/prompts';
import { DashboardListRow } from '@/components/layout/DashboardListRow';
import { tsMs, formatRelative } from '@vox-pop/ui/lib/utils/format-relative';
import { PromptActionMenu } from '../PromptActionMenu';
import { useActiveOrgId } from '../active-org';

/**
 * Which of an org's prompts the list shows (`specs/organizations.md` § 3, "Who
 * hears replies"). Every member hears every org prompt, so this is a filter,
 * not a permission: by default the viewer's own prompts and the ones they
 * follow, with the whole org one pick away.
 */
type OrgPromptScope = 'mine' | 'all';
const ORG_PROMPT_SCOPE_OPTIONS: readonly { value: OrgPromptScope; label: string }[] = [
    { value: 'mine', label: 'Mine and followed' },
    { value: 'all', label: 'All org prompts' },
];

/** In the org's "Mine and followed" view: recorded by the viewer, or followed. */
export function isMineOrFollowed(prompt: PromptView): boolean {
    return prompt.viewerIsAuthor === true || prompt.following === true;
}

interface PromptListPanelProps {
    /** The scrolling list body, so the tab can reset it to the top on a tab tap. */
    scrollRef?: React.Ref<HTMLDivElement>;
    prompts: PromptView[];
    selectedPromptId: string | null;
    onSelectPrompt: (promptId: string) => void;
    /** True when the prompts query failed — rendered distinctly from empty. */
    isError?: boolean;
    /** Retry handler for the error state. */
    onRetry?: () => void;
    /**
     * View state, owned by `PromptsTab` so it can mirror to the URL.
     *
     * It used to live in this component's own `useState`, which made the sort a
     * per-mount accident: choosing one and refreshing silently put the list back
     * to "Recent activity", and the view could not be shared or bookmarked. The
     * Inbox had mirrored its filters all along; lifting these is what lets the
     * three tabs behave the same way.
     */
    query: string;
    onQueryChange: (query: string) => void;
    sortKey: PromptSortKey;
    onSortKeyChange: (sortKey: PromptSortKey) => void;
    statusFilter: PromptStatusFilter;
    onStatusFilterChange: (status: PromptStatusFilter) => void;
}

/**
 * Compact prompt rows for the Prompts tab list pane. All data comes from
 * already-fetched `PromptView`s — sorting, searching and the status filter are
 * client-side against `prompts`, over a bounded set that is already in memory.
 *
 * The rules themselves are in `@vox-pop/shared/types/prompts` rather than
 * inline here, beside the option lists that name them.
 */
export function PromptListPanel({
    scrollRef,
    prompts,
    selectedPromptId,
    onSelectPrompt,
    isError,
    onRetry,
    query,
    onQueryChange,
    sortKey,
    onSortKeyChange,
    statusFilter,
    onStatusFilterChange,
}: PromptListPanelProps) {
    // Owned here, not inside PanelSearch, so the title and the pickers can
    // be genuinely unmounted while search is open — see PanelSearch's note.
    // Seeded open when the tab was deep-linked with a query already applied,
    // matching ReplyFeedPanel: the field has to show what is filtering the list.
    const [searchOpen, setSearchOpen] = useState(() => query.length > 0);
    // Org context only. Local rather than mirrored to the URL: it resets with
    // the context switch (a hard navigation), and "Mine and followed" is the
    // view a member lands on every time.
    const orgId = useActiveOrgId();
    const [scope, setScope] = useState<OrgPromptScope>('mine');
    const scoped = orgId !== null && scope === 'mine';

    const sortedFiltered = useMemo(() => {
        const filtered = prompts.filter(
            (p) =>
                (!scoped || isMineOrFollowed(p)) &&
                matchesPromptStatus(statusFilter, p.record.status) &&
                matchesPromptQuery(query, {
                    title: p.record.title,
                    description: p.record.description,
                }),
        );
        return [...filtered].sort((a, b) =>
            comparePromptsBy(
                sortKey,
                {
                    lastReplyAtMs: tsMs(a.lastReplyAt),
                    createdAtMs: tsMs(a.record.createdAt),
                    replyCount: a.replyCount ?? 0,
                    avgEngagementScore: a.analytics?.avgEngagementScore,
                },
                {
                    lastReplyAtMs: tsMs(b.lastReplyAt),
                    createdAtMs: tsMs(b.record.createdAt),
                    replyCount: b.replyCount ?? 0,
                    avgEngagementScore: b.analytics?.avgEngagementScore,
                },
            ),
        );
    }, [prompts, query, sortKey, statusFilter, scoped]);

    // No prompts at all → a clean empty state with no search/sort affordances
    // (nothing to search or order). Mirrors PeopleListPanel's no-data branch.
    // The filtered-to-empty case below keeps the controls so the user can clear
    // their query.
    if (prompts.length === 0) {
        return (
            <div className="flex flex-col h-full">
                <PanelHeader title="Prompts" headingLevel="h1" />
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
                title={searchOpen ? undefined : 'Prompts'}
                headingLevel="h1"
                left={
                    <PanelSearch
                        open={searchOpen}
                        onOpenChange={setSearchOpen}
                        value={query}
                        onChange={onQueryChange}
                        label="Search Prompts"
                    />
                }
                right={
                    searchOpen ? undefined : (
                        <>
                            {/* Status leads, then sort — "what is shown" before
                                "how it is ordered", the slot order the Inbox's
                                header already reads in. In an org, whose
                                prompts comes first of all. */}
                            {orgId !== null && (
                                <PanelFilter
                                    control={{
                                        id: 'prompt-scope-select',
                                        label: 'Show',
                                        value: scope,
                                        onChange: (v) => setScope(v as OrgPromptScope),
                                        options: ORG_PROMPT_SCOPE_OPTIONS,
                                    }}
                                />
                            )}
                            <PanelFilter
                                control={{
                                    id: 'prompt-status-select',
                                    label: 'View',
                                    value: statusFilter,
                                    onChange: (v) => onStatusFilterChange(v as PromptStatusFilter),
                                    options: PROMPT_STATUS_OPTIONS,
                                }}
                            />
                            <PanelFilter
                                control={{
                                    id: 'prompt-sort-select',
                                    label: 'Sort',
                                    value: sortKey,
                                    onChange: (v) => onSortKeyChange(v as PromptSortKey),
                                    options: PROMPT_SORT_OPTIONS,
                                }}
                            />
                        </>
                    )
                }
            />

            <div ref={scrollRef} className="flex-1 overflow-y-auto">
                {sortedFiltered.length === 0 ? (
                    <div className="h-full flex items-center justify-center p-6">
                        {/* Three distinct reasons the list can be empty while
                            prompts exist, and each has a different way out. The
                            old copy only knew about the search box, so hiding
                            every prompt behind a status filter read as "No
                            prompts yet" — which is not true and does not say
                            which control to touch. */}
                        <EmptyState
                            icon={BarChart3}
                            title={query ? 'No matches' : 'Nothing in this view'}
                            description={
                                query
                                    ? 'Try a different search.'
                                    : scoped
                                        ? 'No prompts of yours or that you follow here. Switch to All org prompts to see your teammates’ prompts and follow them.'
                                        : statusFilter === 'archived'
                                        ? 'You have not archived any prompts.'
                                        : 'No live prompts — switch the view to Archived or All to see the rest.'
                            }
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
    const breakdown = prompt.analytics?.sentimentBreakdown;
    const hasSentiment = !!breakdown && (breakdown.positive + breakdown.neutral + breakdown.negative > 0);

    return (
        <DashboardListRow
            isSelected={isSelected}
            onSelect={onSelect}
            emphasis={status === 'archived' ? 'subtle' : 'default'}
            testId="performance-row"
            title={prompt.record.title || '(untitled)'}
            titleBadges={
                status === 'archived' || prompt.visibility === 'unlisted' ? (
                    <>
                        {status === 'archived' && <StatusBadge status="archived" />}
                        {prompt.visibility === 'unlisted' && <StatusBadge status="unlisted" />}
                    </>
                ) : undefined
            }
            metaLine={<PromptMetaLine prompt={prompt} />}
            extraRow={hasSentiment ? <SentimentBar breakdown={breakdown!} /> : undefined}
            rightSlot={
                <div onClick={(e) => e.stopPropagation()}>
                    <PromptActionMenu prompt={prompt} />
                </div>
            }
        />
    );
}

/**
 * Secondary metadata line for a prompt row.
 *
 * Built as a segment list rather than a fixed three-slot template, because the
 * fixed version produced self-contradicting rows: a prompt with replies but no
 * resolvable `lastReplyAt` rendered "3 replies · No replies yet · —", and the
 * bare em-dash placeholder for a missing score read as a rendering glitch.
 * Segments that have nothing to say are now omitted, and the zero-reply case
 * collapses to a single honest phrase instead of restating itself.
 */
function PromptMetaLine({ prompt }: { prompt: PromptView }) {
    const replyCount = prompt.replyCount ?? 0;
    const avgScore = prompt.analytics?.avgEngagementScore;
    const lastReply = formatRelative(prompt.lastReplyAt);

    const segments: React.ReactNode[] = [];
    if (replyCount === 0) {
        // "0 replies · No replies yet" says the same thing twice.
        segments.push(<span key="empty">No replies yet</span>);
    } else {
        segments.push(
            <span key="count">
                {replyCount} {replyCount === 1 ? 'reply' : 'replies'}
            </span>,
        );
        if (lastReply) {
            segments.push(
                <span
                    key="last"
                    title={new Date(tsMs(prompt.lastReplyAt)).toISOString()}
                    // Wall-clock-dependent, so the server and the client can
                    // render "just now" and "1m ago" for the same instant if
                    // hydration straddles a minute. Same handling as
                    // ReplyListItem's timestamp.
                    suppressHydrationWarning
                >
                    {lastReply}
                </span>,
            );
        }
        if (avgScore != null) {
            segments.push(
                <span key="score" className="tabular-nums" title="Average engagement score (1-10)">
                    {avgScore.toFixed(1)}/10
                </span>,
            );
        }
    }

    return (
        <span className="flex items-center gap-3">
            {segments.map((segment, i) => (
                <React.Fragment key={i}>
                    {i > 0 && <span aria-hidden="true">·</span>}
                    {segment}
                </React.Fragment>
            ))}
        </span>
    );
}

interface SentimentBarProps {
    breakdown: { positive: number; neutral: number; negative: number };
}

/** Shape cues for the row legend; the same icons as the detail panel's legend. */
const SENTIMENT_LEGEND = [
    { key: 'positive', Icon: Smile, bar: 'bg-success', text: 'text-success' },
    { key: 'neutral', Icon: Meh, bar: 'bg-warning', text: 'text-warning' },
    { key: 'negative', Icon: Frown, bar: 'bg-destructive', text: 'text-destructive' },
] as const;

function SentimentBar({ breakdown }: SentimentBarProps) {
    const total = breakdown.positive + breakdown.neutral + breakdown.negative;
    if (total === 0) return null;
    const pct = (n: number) => (n / total) * 100;
    const label = `Sentiment: ${breakdown.positive} positive, ${breakdown.neutral} neutral, ${breakdown.negative} negative`;
    const present = SENTIMENT_LEGEND.filter(({ key }) => breakdown[key] > 0);
    return (
        // The bar plus an inline legend: an icon and a count per sentiment, so
        // the row reads without telling hues apart (`docs/ux-audit-2026-07.md`
        // D8; it was a 4px colour-only bar). `gap-px` keeps adjacent segments
        // apart. One accessible name covers both; the visual parts are hidden.
        <div className="flex items-center gap-3" role="img" aria-label={label} title={label}>
            <div className="flex h-1 min-w-0 flex-1 gap-px overflow-hidden rounded-full bg-muted" aria-hidden="true">
                {present.map(({ key, bar }) => (
                    <div key={key} className={bar} style={{ width: `${pct(breakdown[key])}%` }} />
                ))}
            </div>
            <span className="flex shrink-0 items-center gap-2 text-2xs tabular-nums text-muted-foreground" aria-hidden="true">
                {present.map(({ key, Icon, text }) => (
                    <span key={key} className="inline-flex items-center gap-0.5">
                        <Icon className={`h-3 w-3 ${text}`} />
                        {breakdown[key]}
                    </span>
                ))}
            </span>
        </div>
    );
}

