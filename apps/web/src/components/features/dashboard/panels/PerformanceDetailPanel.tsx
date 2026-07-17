'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { PromptView, ReplyView } from 'shared/types/views';
import { Badge } from '@vox-pop/ui/components/ui/badge';
import { EmptyState } from '@vox-pop/ui/components/ui/EmptyState';
import { Skeleton } from '@vox-pop/ui/components/ui/skeleton';
import { Archive, ArrowLeft, BarChart3, Eye } from 'lucide-react';
import { toast } from 'sonner';
import { useQueryClient } from '@tanstack/react-query';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { PanelHeader } from '@/components/layout/PanelHeader';
import { PromptActionMenu } from '../PromptActionMenu';
import { ReplyList } from '../ReplyList';
import { DotMark, ListenDot } from '@vox-pop/embed-ui';

interface PerformanceDetailPanelProps {
    prompt: PromptView | null;
    /**
     * The prompt's replies, fetched by `PerformanceTab` (a thread read). Direct
     * replies only — see the reply-list section below for why that can differ
     * from the `Replies` metric.
     */
    replies: ReplyView[];
    isLoadingReplies: boolean;
    onBack: () => void;
}

/**
 * Drill-down view for a single prompt in the Performance tab. Surfaces the
 * sentiment breakdown as a stacked bar with counts, plus lifecycle controls
 * (archive ↔ activate) and the same share menu used in the list rows.
 *
 * Delete is intentionally not wired here — the existing `/prompts/:id`
 * delete surface isn't exposed via the action bar today; treating it as a
 * follow-up keeps this PR's scope tight.
 */
export function PerformanceDetailPanel({ prompt, replies, isLoadingReplies, onBack }: PerformanceDetailPanelProps) {
    const queryClient = useQueryClient();
    const authenticatedApi = useAuthenticatedApi();
    const [isUpdatingStatus, setIsUpdatingStatus] = useState(false);
    const [playingId, setPlayingId] = useState<string | null>(null);
    const audioRef = useRef<HTMLAudioElement | null>(null);
    /** The reply whose playback was most recently requested — see `togglePlay`. */
    const requestedIdRef = useRef<string | null>(null);

    // One reused Audio element, torn down on unmount — a fresh element per row
    // would leave a live decoder behind for every reply ever played. Clearing
    // `src` is what actually stops an in-flight fetch; pausing alone leaves it
    // buffering. Handlers come off FIRST: clearing `src` fires `error`, which
    // would otherwise toast a playback failure on the way out.
    useEffect(() => () => {
        const audio = audioRef.current;
        if (!audio) return;
        audio.pause();
        audio.onended = null;
        audio.onerror = null;
        audio.src = '';
        audioRef.current = null;
    }, []);

    // Stop playback when the panel switches prompts: the element outlives the
    // list, so without this the previous prompt's reply keeps playing under a
    // list that no longer contains it.
    useEffect(() => {
        audioRef.current?.pause();
        requestedIdRef.current = null;
        setPlayingId(null);
    }, [prompt?.record.id]);

    const togglePlay = useCallback((reply: ReplyView, e?: React.MouseEvent) => {
        e?.stopPropagation();
        if (playingId === reply.record.id) {
            audioRef.current?.pause();
            requestedIdRef.current = null;
            setPlayingId(null);
            return;
        }
        // `audioUrl` is required by the schema; guard anyway so a bypass can't
        // fire a request at `/api/v1/audio?url=`.
        if (!reply.record.audioUrl) return;
        if (!audioRef.current) audioRef.current = new Audio();
        else audioRef.current.pause();
        const audio = audioRef.current;

        // Only react if THIS reply is still the current one. The element is
        // shared, so an `ended`/`error` belonging to a row the user already
        // switched away from must not stop the row they switched to. Tracked on
        // a ref, not `playingId`: these closures outlive the render that made
        // them, and the check must not sit inside a state updater (StrictMode
        // double-invokes those, which would toast twice).
        requestedIdRef.current = reply.record.id;
        const isStale = () => requestedIdRef.current !== reply.record.id;
        const clearIfCurrent = () => {
            if (isStale()) return;
            setPlayingId(null);
        };
        const failIfCurrent = () => {
            if (isStale()) return;
            setPlayingId(null);
            toast.error('Playback failed');
        };

        audio.src = reply.record.audioUrl;
        audio.onended = clearIfCurrent;
        // Catches mid-stream decode/network failures, which never reject `play()`.
        audio.onerror = failIfCurrent;
        audio.play().catch((err: Error) => {
            // Aborts are expected when the user switches rows mid-load.
            if (err.name === 'AbortError') return;
            // Without this the row stays stuck showing Pause forever.
            failIfCurrent();
        });
        setPlayingId(reply.record.id);
    }, [playingId]);

    if (!prompt) {
        return (
            <div className="h-full flex items-center justify-center p-8">
                <EmptyState
                    icon={BarChart3}
                    title="Select a prompt"
                    description="Choose a prompt from the list to see its performance details."
                />
            </div>
        );
    }

    const isActive = prompt.record.status === 'live';
    const avgScore = prompt.analytics?.avgEngagementScore;
    const breakdown = prompt.analytics?.sentimentBreakdown;
    const replyCount = prompt.replyCount ?? 0;
    const totalSentimentCounted = breakdown
        ? breakdown.positive + breakdown.neutral + breakdown.negative
        : 0;

    const handleToggleStatus = async () => {
        setIsUpdatingStatus(true);
        try {
            const newStatus = isActive ? 'archived' : 'live';
            await authenticatedApi.patchData(`/prompts/${prompt.record.id}/status`, { status: newStatus });
            queryClient.invalidateQueries({ queryKey: ['prompts'] });
            queryClient.invalidateQueries({ queryKey: ['activePrompt'] });
            toast.success(`Prompt ${newStatus === 'live' ? 'activated' : 'archived'}`);
        } catch (error) {
            toast.error(error instanceof Error ? error.message : 'An error occurred');
        } finally {
            setIsUpdatingStatus(false);
        }
    };

    return (
        <div className="h-full flex flex-col">
            <PanelHeader
                title="Prompt"
                left={
                    <button
                        type="button"
                        onClick={onBack}
                        className="md:hidden p-1.5 rounded hover:bg-accent text-muted-foreground hover:text-foreground transition-colors -ml-1"
                        aria-label="Back to list"
                    >
                        <ArrowLeft className="h-4 w-4" />
                    </button>
                }
                right={
                    <>
                        <button
                            type="button"
                            onClick={handleToggleStatus}
                            disabled={isUpdatingStatus}
                            className="p-1.5 rounded hover:bg-accent text-muted-foreground hover:text-foreground transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                            aria-label={isActive ? 'Archive prompt' : 'Activate prompt'}
                            title={isActive ? 'Archive' : 'Activate'}
                        >
                            {isActive ? <Archive className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                        </button>
                        <PromptActionMenu prompt={prompt} size="default" />
                    </>
                }
            />

            <div className="flex-1 overflow-y-auto px-5 py-5 space-y-6">
                <div>
                    <div className="flex items-center gap-2 mb-2">
                        <h2 className="text-xl font-semibold">{prompt.record.title || '(untitled)'}</h2>
                        {!isActive && <Badge variant="secondary">Archived</Badge>}
                    </div>
                    {prompt.record.description && (
                        <p className="text-sm text-muted-foreground whitespace-pre-line">{prompt.record.description}</p>
                    )}
                </div>

                {/* Prompt audio — same DotMark + ListenDot play affordance the
                    reply detail panel uses, so the prompt's own question is
                    playable here too. */}
                {prompt.record.audioUrl && (
                    <div className="flex flex-col items-center py-2">
                        <DotMark variant="filled" tone="primary" className="w-40 h-40">
                            <ListenDot
                                audioUrl={prompt.record.audioUrl}
                                peaks={prompt.record.waveformPeaks}
                                mediaSession={{
                                    title: prompt.record.title || 'Prompt',
                                    artist: 'Vox Pop prompt',
                                }}
                            />
                        </DotMark>
                    </div>
                )}

                <section aria-labelledby="performance-summary-heading" className="grid grid-cols-2 gap-4">
                    <h3 id="performance-summary-heading" className="sr-only">Summary metrics</h3>
                    <Metric label="Replies" value={String(replyCount)} />
                    <Metric
                        label="Avg engagement"
                        value={avgScore != null ? `${avgScore.toFixed(1)} / 10` : '—'}
                        hint={avgScore == null ? 'No enriched replies yet' : undefined}
                    />
                </section>

                <section aria-labelledby="sentiment-heading">
                    <h3 id="sentiment-heading" className="text-sm font-medium mb-2">Sentiment</h3>
                    {breakdown && totalSentimentCounted > 0 ? (
                        <div className="space-y-2">
                            <SentimentStackedBar breakdown={breakdown} />
                            <SentimentLegend breakdown={breakdown} />
                        </div>
                    ) : (
                        <p className="text-sm text-muted-foreground">
                            No sentiment data yet. Replies are scored when AI enrichment completes.
                        </p>
                    )}
                </section>

                {/* The prompt's replies. Deliberately NOT captioned with a count:
                    this lists the prompt's DIRECT replies (Antiphony's thread read
                    is `reply.parent`-scoped), while the `Replies` metric above
                    counts the whole thread — `reply-creation.ts` increments it on
                    the thread ROOT, so a reply-to-a-reply lands in the metric but
                    not in this list. Two numbers that disagree is worse than one.
                    Archived replies are filtered out upstream by `useDashboardData`. */}
                <section aria-labelledby="replies-heading">
                    <h3 id="replies-heading" className="text-sm font-medium mb-2">Replies</h3>
                    {isLoadingReplies ? (
                        <div className="space-y-2" aria-hidden="true">
                            <Skeleton className="h-16 w-full" />
                            <Skeleton className="h-16 w-full" />
                        </div>
                    ) : replies.length === 0 ? (
                        <p className="text-sm text-muted-foreground">
                            No replies yet. Share the prompt link to start collecting them.
                        </p>
                    ) : (
                        <div className="-mx-5">
                            <ReplyList
                                replies={replies}
                                playingId={playingId}
                                selectedReplyId={playingId ?? undefined}
                                onSelect={togglePlay}
                                onTogglePlay={togglePlay}
                            />
                        </div>
                    )}
                </section>
            </div>
        </div>
    );
}

interface MetricProps {
    label: string;
    value: string;
    hint?: string;
}

function Metric({ label, value, hint }: MetricProps) {
    return (
        <div className="rounded-lg border border-border p-3">
            <div className="text-xs text-muted-foreground">{label}</div>
            <div className="mt-1 text-2xl font-semibold tabular-nums">{value}</div>
            {hint && <div className="mt-1 text-xs text-muted-foreground">{hint}</div>}
        </div>
    );
}

interface SentimentProps {
    breakdown: { positive: number; neutral: number; negative: number };
}

function SentimentStackedBar({ breakdown }: SentimentProps) {
    const total = breakdown.positive + breakdown.neutral + breakdown.negative;
    if (total === 0) return null;
    const pct = (n: number) => (n / total) * 100;
    return (
        <div
            className="flex h-3 w-full overflow-hidden rounded-full bg-muted"
            role="img"
            aria-label={`Sentiment breakdown: ${breakdown.positive} positive, ${breakdown.neutral} neutral, ${breakdown.negative} negative`}
        >
            {breakdown.positive > 0 && <div className="bg-emerald-500" style={{ width: `${pct(breakdown.positive)}%` }} />}
            {breakdown.neutral > 0 && <div className="bg-amber-400" style={{ width: `${pct(breakdown.neutral)}%` }} />}
            {breakdown.negative > 0 && <div className="bg-rose-500" style={{ width: `${pct(breakdown.negative)}%` }} />}
        </div>
    );
}

function SentimentLegend({ breakdown }: SentimentProps) {
    return (
        <div className="flex items-center gap-4 text-xs text-muted-foreground">
            <LegendItem color="bg-emerald-500" label="Positive" count={breakdown.positive} />
            <LegendItem color="bg-amber-400" label="Neutral" count={breakdown.neutral} />
            <LegendItem color="bg-rose-500" label="Negative" count={breakdown.negative} />
        </div>
    );
}

function LegendItem({ color, label, count }: { color: string; label: string; count: number }) {
    return (
        <div className="flex items-center gap-1.5">
            <span className={`inline-block h-2 w-2 rounded-full ${color}`} aria-hidden="true" />
            <span>{label}</span>
            <span className="tabular-nums">{count}</span>
        </div>
    );
}
