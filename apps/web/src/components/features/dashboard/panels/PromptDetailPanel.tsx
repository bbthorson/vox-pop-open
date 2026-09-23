'use client';

import React, { useCallback, useEffect, useState } from 'react';
import type { PromptView, ReplyView } from 'shared/types/views';
import { Badge } from '@vox-pop/ui/components/ui/badge';
import { EmptyState } from '@vox-pop/ui/components/ui/EmptyState';
import { Skeleton } from '@vox-pop/ui/components/ui/skeleton';
import { Button } from '@vox-pop/ui/components/ui/button';
import { Archive, ArrowLeft, BarChart3, Eye, Share2, X } from 'lucide-react';
import { toast } from 'sonner';
import { useQueryClient } from '@tanstack/react-query';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { PanelHeader } from '@/components/layout/PanelHeader';
import { SharePromptDialog } from '../SharePromptDialog';
import { ReplyList } from '../ReplyList';
import { AudioDot, DOT_SIZE, EditorialMeta } from '@vox-pop/brand-ui';
import { useAudioPlayback } from '@/hooks/use-audio-playback';
import { preferredAudioUrl } from '@/lib/reply-audio';
import { summarizeReach, formatReplyRate } from '@/lib/prompt-reach';

interface PromptDetailPanelProps {
    prompt: PromptView | null;
    /**
     * The prompt's replies, fetched by `PromptsTab` (a thread read). Direct
     * replies only — see the reply-list section below for why that can differ
     * from the `Replies` metric.
     */
    replies: ReplyView[];
    isLoadingReplies: boolean;
    onBack: () => void;
    /**
     * This prompt was just published from `/prompts/new`. Leads the pane with
     * the "Share this prompt" callout — the third step of the creation flow
     * (tech-debt #4b "distribute", archived to
     * `docs/archive/tech-debt-resolved-2026H1.md`), which is where a brand-new
     * prompt with no replies actually needs the creator to go next.
     */
    justPublished?: boolean;
    /** Dismiss the post-publish callout. */
    onDismissJustPublished?: () => void;
}

/**
 * Drill-down view for a single prompt in the Prompts tab. Surfaces the
 * sentiment breakdown as a stacked bar with counts, plus lifecycle controls
 * (archive ↔ activate) and the same share menu used in the list rows.
 *
 * Delete is intentionally not wired here — the existing `/prompts/:id`
 * delete surface isn't exposed via the action bar today; treating it as a
 * follow-up keeps this PR's scope tight.
 */
export function PromptDetailPanel({
    prompt,
    replies,
    isLoadingReplies,
    onBack,
    justPublished = false,
    onDismissJustPublished,
}: PromptDetailPanelProps) {
    const queryClient = useQueryClient();
    const authenticatedApi = useAuthenticatedApi();
    const [isUpdatingStatus, setIsUpdatingStatus] = useState(false);
    const [shareOpen, setShareOpen] = useState(false);

    // Shared with the inbox — see `useAudioPlayback` for the single-element
    // rationale and the staleness guard.
    const { playingId, toggle, stop } = useAudioPlayback({
        onError: () => toast.error('Playback failed'),
    });

    // Stop playback when the panel switches prompts: the element outlives the
    // list, so without this the previous prompt's reply keeps playing under a
    // list that no longer contains it.
    const promptId = prompt?.record.id;
    useEffect(() => {
        stop();
    }, [promptId, stop]);

    const togglePlay = useCallback(
        (reply: ReplyView, e?: React.MouseEvent) => {
            e?.stopPropagation();
            toggle(reply.record.id, preferredAudioUrl(reply));
        },
        [toggle],
    );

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
                /* The prompt's own title, not the word "Prompt" — see the
                   note in ReplyDetailPanel. Untitled drafts keep a readable
                   fallback rather than rendering an empty bar. */
                title={prompt.record.title || 'Untitled prompt'}
                titleAs="instance"
                left={
                    <button
                        type="button"
                        onClick={onBack}
                        className="md:hidden -ml-2 p-2 rounded hover:bg-primary/10 text-muted-foreground hover:text-foreground transition-colors"
                        aria-label="Back to prompts"
                    >
                        <ArrowLeft className="h-5 w-5" />
                    </button>
                }
                right={
                    <>
                        <button
                            type="button"
                            onClick={handleToggleStatus}
                            disabled={isUpdatingStatus}
                            className="p-1.5 rounded hover:bg-primary/10 text-muted-foreground hover:text-foreground transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                            aria-label={isActive ? 'Archive prompt' : 'Activate prompt'}
                            title={isActive ? 'Archive' : 'Activate'}
                        >
                            {isActive ? <Archive className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                        </button>
                        {/* Drives the pane's own SharePromptDialog rather than
                            `PromptActionMenu` (which carries its own instance) —
                            the header action and the post-publish callout must
                            open the same dialog, not two copies of it. */}
                        <button
                            type="button"
                            onClick={() => setShareOpen(true)}
                            className="p-1.5 rounded hover:bg-primary/10 text-muted-foreground hover:text-foreground transition-colors"
                            aria-label="Share prompt"
                            title="Share"
                        >
                            <Share2 className="h-4 w-4" />
                        </button>
                    </>
                }
            />

            <div className="flex-1 overflow-y-auto px-5 py-5 space-y-6">
                {/* Post-publish distribute step. Inline rather than an
                    auto-opened modal: on mobile this pane is itself sliding in
                    over the list, and a dialog landing on top of that transition
                    reads as an interruption. The creator opens the share surface
                    when they're ready — but they can't miss that it's there. */}
                {justPublished && (
                    <section
                        aria-labelledby="just-published-heading"
                        className="relative rounded-lg border border-primary/30 bg-primary/5 p-4"
                        data-testid="prompt-published-share-callout"
                    >
                        <button
                            type="button"
                            onClick={onDismissJustPublished}
                            className="absolute top-2 right-2 p-1.5 rounded text-muted-foreground hover:text-foreground hover:bg-primary/10 transition-colors"
                            aria-label="Dismiss share suggestion"
                        >
                            <X className="h-4 w-4" />
                        </button>
                        <EditorialMeta as="p" className="text-primary">
                            Your prompt is live
                        </EditorialMeta>
                        <h3 id="just-published-heading" className="mt-1 text-base font-semibold">
                            Share this prompt
                        </h3>
                        <p className="mt-1 text-sm text-muted-foreground">
                            Nobody can reply until they have the link. Send it to your audience and
                            their answers land right here.
                        </p>
                        <Button
                            type="button"
                            className="mt-3"
                            onClick={() => setShareOpen(true)}
                            data-testid="prompt-published-share-button"
                        >
                            <Share2 className="h-4 w-4 mr-2" />
                            {/* Not "Share this prompt" again — the heading two
                                lines up already says that. */}
                            Get the link
                        </Button>
                    </section>
                )}

                <div>
                    <div className="flex items-center gap-2 mb-2">
                        <h2 className="text-xl font-semibold">{prompt.record.title || '(untitled)'}</h2>
                        {!isActive && <Badge variant="secondary">Archived</Badge>}
                    </div>
                    {prompt.record.description && (
                        <p className="text-sm text-muted-foreground whitespace-pre-line">{prompt.record.description}</p>
                    )}
                </div>

                {/* Prompt audio — same AudioDot play affordance the
                    reply detail panel uses, so the prompt's own question is
                    playable here too. */}
                {prompt.record.audioUrl && (
                    <div className="flex flex-col items-center py-2">
                        <AudioDot
                            className={DOT_SIZE.panel}
                            audioUrl={prompt.record.audioUrl}
                            peaks={prompt.record.waveformPeaks}
                            mediaSession={{
                                title: prompt.record.title || 'Prompt',
                                artist: 'Vox Pop prompt',
                            }}
                        />
                    </div>
                )}

                <ReachSection prompt={prompt} />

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

            {/* One share surface for the pane: the header action and the
                post-publish callout both drive this instance. */}
            <SharePromptDialog prompt={prompt} open={shareOpen} onOpenChange={setShareOpen} />
        </div>
    );
}

interface MetricProps {
    label: string;
    value: string;
    hint?: string;
}

/**
 * Reach — how many people the prompt actually got in front of.
 * `specs/prompt-reach-analytics.md` § 10.
 *
 * This exists because a reply count alone is a numerator with no denominator:
 * "12 replies" cannot tell a creator whether the prompt is bad or the
 * distribution is, and those have opposite fixes. It sits ABOVE the summary
 * metrics deliberately — reach is the context the reply count is read in, so it
 * should be read first.
 *
 * The numbers are advisory. The beacon feeding them is public and inflatable
 * (spec § 8), so nothing here may become an input to billing, gating or
 * ranking.
 */
function ReachSection({ prompt }: { prompt: PromptView }) {
    const reach = summarizeReach(prompt);

    if (reach.state === 'untracked') {
        return (
            <section aria-labelledby="reach-heading">
                <h3 id="reach-heading" className="text-sm font-medium mb-2">Reach</h3>
                <p className="text-sm text-muted-foreground">
                    Not tracked — this prompt was published before view counting existed. New
                    prompts, and any new views of this one, are counted from now on.
                </p>
            </section>
        );
    }

    return (
        <section aria-labelledby="reach-heading" className="space-y-2">
            <h3 id="reach-heading" className="text-sm font-medium">Reach</h3>
            {/* Two columns, or three once listens exist — matching the summary
                grid below rather than inventing a second column rhythm. */}
            <div className={`grid gap-4 ${reach.listens === undefined ? 'grid-cols-2' : 'grid-cols-3'}`}>
                <Metric label="Views" value={String(reach.views)} />
                {reach.listens !== undefined && <Metric label="Listens" value={String(reach.listens)} />}
                <Metric
                    label="Reply rate"
                    /* An em dash, not "0%": below the floor we do not know the
                       rate, and 0% is a claim about it. */
                    value={reach.replyRate === null ? '—' : formatReplyRate(reach.replyRate)}
                />
            </div>
            {reach.note && <p className="text-sm text-muted-foreground">{reach.note}</p>}
        </section>
    );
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
            {breakdown.positive > 0 && <div className="bg-success" style={{ width: `${pct(breakdown.positive)}%` }} />}
            {breakdown.neutral > 0 && <div className="bg-warning" style={{ width: `${pct(breakdown.neutral)}%` }} />}
            {breakdown.negative > 0 && <div className="bg-destructive" style={{ width: `${pct(breakdown.negative)}%` }} />}
        </div>
    );
}

function SentimentLegend({ breakdown }: SentimentProps) {
    return (
        <div className="flex items-center gap-4 text-xs text-muted-foreground">
            <LegendItem color="bg-success" label="Positive" count={breakdown.positive} />
            <LegendItem color="bg-warning" label="Neutral" count={breakdown.neutral} />
            <LegendItem color="bg-destructive" label="Negative" count={breakdown.negative} />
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
