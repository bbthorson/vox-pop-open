'use client';

import React, { useCallback, useEffect, useState } from 'react';
import type { PromptView, ReplyView } from 'shared/types/views';
import { Badge } from '@vox-pop/ui/components/ui/badge';
import { EmptyState } from '@vox-pop/ui/components/ui/EmptyState';
import { Skeleton } from '@vox-pop/ui/components/ui/skeleton';
import { Archive, ArrowLeft, BarChart3, Bell, BellOff, Eye, EyeOff, Frown, Globe, Meh, Share2, Smile } from 'lucide-react';
import { toast } from 'sonner';
import { useQueryClient } from '@tanstack/react-query';
import { invalidateReplyCaches } from '@/hooks/reply-cache';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { PanelHeader } from '@/components/layout/PanelHeader';
import { PaneSection } from '@/components/layout/PaneSection';
import { IconButton } from '@vox-pop/ui/components/ui/icon-button';
import { Stat } from '@vox-pop/ui/components/ui/stat';
import { SharePromptDialog } from '../SharePromptDialog';
import { PublishedShareCallout } from './PublishedShareCallout';
import { ReplyList } from '../ReplyList';
import { AudioDot, DOT_SIZE } from '@vox-pop/brand-ui';
import { useAudioPlayback } from '@/hooks/use-audio-playback';
import { preferredAudioUrl } from '@/lib/reply-audio';
import { describePromptPerformance, type PromptPerformance } from 'shared/types/prompt-performance';
import { FeatureUpsell } from '@/components/features/billing/FeatureUpsell';
import { useOrgSettings } from '@/hooks/use-org-settings';
import { promptFollowPath, useActiveOrgId, useIsActiveOrgAdmin } from '../active-org';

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
     * the prompt's link, ready to send (`PublishedShareCallout`) — the third step of the creation flow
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
 * (archive ↔ activate, listed ↔ unlisted) and the same share menu used in the
 * list rows.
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
    const [isUpdatingVisibility, setIsUpdatingVisibility] = useState(false);
    const [shareOpen, setShareOpen] = useState(false);
    const [isUpdatingFollow, setIsUpdatingFollow] = useState(false);
    // Org context (`specs/organizations.md` § 3): the org owns its prompts, so
    // its owners and admins manage any of them; the org decides whether they
    // may be unlisted. Display only — the BFF checks both on every write.
    const orgId = useActiveOrgId();
    const isOrgAdmin = useIsActiveOrgAdmin();
    const { data: orgSettings } = useOrgSettings(orgId);

    // Shared with the inbox — see `useAudioPlayback` for the single-element
    // rationale and the staleness guard.
    const { playingId, toggle, stop } = useAudioPlayback({
        // Reply audio URLs are signed and expire; refetch so a retry plays.
        // See `ReplyFeedPanel`.
        onError: () => {
            toast.error('Playback failed');
            invalidateReplyCaches(queryClient);
        },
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
    const performance = describePromptPerformance(prompt);

    const handleToggleStatus = async () => {
        setIsUpdatingStatus(true);
        try {
            const newStatus = isActive ? 'archived' : 'live';
            await authenticatedApi.patchData(`/prompts/${encodeURIComponent(prompt.record.id)}/status`, { status: newStatus });
            queryClient.invalidateQueries({ queryKey: ['prompts'] });
            queryClient.invalidateQueries({ queryKey: ['activePrompt'] });
            toast.success(`Prompt ${newStatus === 'live' ? 'activated' : 'archived'}`);
        } catch (error) {
            toast.error(error instanceof Error ? error.message : 'An error occurred');
        } finally {
            setIsUpdatingStatus(false);
        }
    };

    const isUnlisted = prompt.visibility === 'unlisted';
    // In the personal context every prompt is the viewer's own. In an org a
    // teammate's prompt is heard, followed and shared, not managed — unless the
    // viewer is an owner or admin.
    const isOwnPrompt = orgId === null || prompt.viewerIsAuthor !== false;
    const canManage = isOwnPrompt || isOrgAdmin;
    // Unlisting an org prompt is the org's call; listing one again never is.
    const canToggleVisibility =
        canManage && (orgId === null || isUnlisted || orgSettings?.allowMemberUnlisting === true);
    const isFollowing = prompt.following === true;

    // Follow a teammate's prompt: it joins "Mine and followed" and its new
    // replies notify the follower (`PUT`/`DELETE …/follow`).
    const handleToggleFollow = async () => {
        if (!orgId) return;
        setIsUpdatingFollow(true);
        try {
            const path = promptFollowPath(orgId, prompt.record.id);
            if (isFollowing) await authenticatedApi.deleteData(path);
            else await authenticatedApi.putData(path);
            queryClient.invalidateQueries({ queryKey: ['prompts'] });
            toast.success(isFollowing ? 'Unfollowed' : 'Following: new replies will notify you');
        } catch (error) {
            toast.error(error instanceof Error ? error.message : 'An error occurred');
        } finally {
            setIsUpdatingFollow(false);
        }
    };

    // Unlisted keeps the prompt off the creator's public profile; the link,
    // embed and replies all keep working (`PATCH /prompts/:id/visibility`).
    const handleToggleVisibility = async () => {
        setIsUpdatingVisibility(true);
        try {
            const visibility = isUnlisted ? 'public' : 'unlisted';
            await authenticatedApi.patchData(`/prompts/${encodeURIComponent(prompt.record.id)}/visibility`, { visibility });
            queryClient.invalidateQueries({ queryKey: ['prompts'] });
            queryClient.invalidateQueries({ queryKey: ['activePrompt'] });
            toast.success(
                visibility === 'unlisted'
                    ? 'Unlisted: hidden from your profile, still open to anyone with the link'
                    : 'Listed on your profile',
            );
        } catch (error) {
            toast.error(error instanceof Error ? error.message : 'An error occurred');
        } finally {
            setIsUpdatingVisibility(false);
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
                    <IconButton onClick={onBack} className="md:hidden -ml-1.5" aria-label="Back to prompts">
                        <ArrowLeft />
                    </IconButton>
                }
                right={
                    <>
                        {!isOwnPrompt && (
                            <IconButton
                                onClick={handleToggleFollow}
                                disabled={isUpdatingFollow}
                                aria-pressed={isFollowing}
                                aria-label={isFollowing ? 'Unfollow prompt' : 'Follow prompt'}
                                title={isFollowing ? 'Unfollow' : 'Follow (get notified of new replies)'}
                                data-testid="prompt-follow-toggle"
                            >
                                {isFollowing ? <BellOff /> : <Bell />}
                            </IconButton>
                        )}
                        {canToggleVisibility && (
                        <IconButton
                            onClick={handleToggleVisibility}
                            disabled={isUpdatingVisibility}
                            aria-label={isUnlisted ? 'Show prompt on your profile' : 'Unlist prompt'}
                            title={isUnlisted ? 'Show on profile' : 'Unlist (hide from profile, keep the link)'}
                        >
                            {isUnlisted ? <Globe /> : <EyeOff />}
                        </IconButton>
                        )}
                        {canManage && (
                        <IconButton
                            onClick={handleToggleStatus}
                            disabled={isUpdatingStatus}
                            aria-label={isActive ? 'Archive prompt' : 'Activate prompt'}
                            title={isActive ? 'Archive' : 'Activate'}
                        >
                            {isActive ? <Archive /> : <Eye />}
                        </IconButton>
                        )}
                        {/* Drives the pane's own SharePromptDialog rather than
                            `PromptActionMenu` (which carries its own instance) —
                            the header action and the post-publish callout must
                            open the same dialog, not two copies of it. */}
                        <IconButton onClick={() => setShareOpen(true)} aria-label="Share prompt" title="Share">
                            <Share2 />
                        </IconButton>
                    </>
                }
            />

            <div className="flex-1 overflow-y-auto px-5 py-5 space-y-6">
                {/* Post-publish distribute step: the link, ready to send.
                    See PublishedShareCallout for why it is inline. */}
                {justPublished && (
                    <PublishedShareCallout
                        prompt={prompt}
                        onDismiss={onDismissJustPublished}
                        onOpenShareDialog={() => setShareOpen(true)}
                    />
                )}

                <div>
                    <div className="flex items-center gap-2 mb-2">
                        <h2 className="text-xl font-semibold">{prompt.record.title || '(untitled)'}</h2>
                        {!isActive && <Badge variant="secondary">Archived</Badge>}
                        {isUnlisted && <Badge variant="secondary">Unlisted</Badge>}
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

                <ReachSection reach={performance.reach} prompt={prompt} />

                <PaneSection title="Summary metrics" srOnlyTitle>
                    <div className="grid grid-cols-2 gap-4">
                        <Stat label="Replies" value={performance.summary.replies} />
                        <Stat
                            label="Avg engagement"
                            value={performance.summary.avgEngagement}
                            hint={performance.summary.avgEngagementHint}
                        />
                    </div>
                </PaneSection>

                {/* Sentiment is the recorder's enrichment (§ 3, "What a
                    teammate hears"), so a teammate's prompt has none to show. */}
                {isOwnPrompt && (
                <PaneSection title="Sentiment">
                    {performance.sentiment.kind === 'chart' ? (
                        <div className="space-y-2">
                            <SentimentStackedBar sentiment={performance.sentiment} />
                            <SentimentLegend sentiment={performance.sentiment} />
                        </div>
                    ) : performance.sentiment.kind === 'gated' ? (
                        // The gate is at the enrichment, not here — this panel
                        // only surfaces it. See `dashboard-prompt-analytics.md`.
                        <FeatureUpsell feature="enrichment.ai-metadata" />
                    ) : (
                        <p className="text-sm text-muted-foreground">{performance.sentiment.message}</p>
                    )}
                </PaneSection>
                )}

                {/* The prompt's replies. Deliberately NOT captioned with a count:
                    this lists the prompt's DIRECT replies (Antiphony's thread read
                    is `reply.parent`-scoped), while the `Replies` metric above
                    counts the whole thread — `reply-creation.ts` increments it on
                    the thread ROOT, so a reply-to-a-reply lands in the metric but
                    not in this list. Two numbers that disagree is worse than one.
                    Archived replies are filtered out upstream by `useDashboardData`. */}
                <PaneSection title="Replies">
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
                </PaneSection>
            </div>

            {/* One share surface for the pane: the header action and the
                post-publish callout both drive this instance. */}
            <SharePromptDialog prompt={prompt} open={shareOpen} onOpenChange={setShareOpen} />
        </div>
    );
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
interface BlueskyEngagement {
    likeCount: number;
    repostCount: number;
    quoteCount: number;
    replyCount: number;
    webUrl: string;
}

function ReachSection({ reach, prompt }: { reach: PromptPerformance['reach']; prompt: PromptView }) {
    const authenticatedApi = useAuthenticatedApi();
    const [bskyState, setBskyState] = useState<{
        promptId: string;
        data: BlueskyEngagement | null;
    } | null>(null);
    const hasPost = Boolean(prompt.blueskyPost);
    const promptId = prompt.record.id;
    const bsky = hasPost && bskyState?.promptId === promptId ? bskyState.data : null;

    useEffect(() => {
        if (!hasPost) return;
        let live = true;
        authenticatedApi
            .getData<BlueskyEngagement | null>(
                `/atproto/posting/prompts/${encodeURIComponent(promptId)}/engagement`,
            )
            .then((data) => {
                if (live) setBskyState({ promptId, data: data ?? null });
            })
            .catch(() => {
                if (live) setBskyState({ promptId, data: null });
            });
        return () => {
            live = false;
        };
    }, [authenticatedApi, hasPost, promptId]);

    return (
        <PaneSection title="Reach">
            {reach.kind === 'untracked' ? (
                <p className="text-sm text-muted-foreground">{reach.message}</p>
            ) : (
                <>
                    {/* Two columns, or three once listens exist — matching the summary
                        grid below rather than inventing a second column rhythm. */}
                    <div className={`grid gap-4 ${reach.stats.length === 2 ? 'grid-cols-2' : 'grid-cols-3'}`}>
                        {reach.stats.map((s) => (
                            <Stat key={s.label} label={s.label} value={s.value} />
                        ))}
                    </div>
                    {reach.note && <p className="mt-2 text-sm text-muted-foreground">{reach.note}</p>}
                </>
            )}

            {bsky && (
                <div className="mt-4 border-t border-border pt-3" data-testid="reach-bluesky">
                    <div className="mb-2 flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-muted-foreground">On Bluesky</span>
                        <a
                            href={bsky.webUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-xs text-primary underline underline-offset-4"
                        >
                            Open thread
                        </a>
                    </div>
                    <div className="grid grid-cols-4 gap-3">
                        <Stat label="Likes" value={String(bsky.likeCount)} />
                        <Stat label="Reposts" value={String(bsky.repostCount)} />
                        <Stat label="Quotes" value={String(bsky.quoteCount)} />
                        <Stat label="Replies" value={String(bsky.replyCount)} />
                    </div>
                </div>
            )}
        </PaneSection>
    );
}

type SentimentChart = Extract<PromptPerformance['sentiment'], { kind: 'chart' }>;

const SENTIMENT_COLOR = { positive: 'bg-success', neutral: 'bg-warning', negative: 'bg-destructive' } as const;

/**
 * The legend's shape cue. In the light registers success and destructive are
 * both dark enough to be text-safe, so they sit close in lightness; a
 * red-green colour-blind reader needs a second signal to match legend to bar.
 */
const SENTIMENT_ICON = {
    positive: { Icon: Smile, text: 'text-success' },
    neutral: { Icon: Meh, text: 'text-warning' },
    negative: { Icon: Frown, text: 'text-destructive' },
} as const;

function SentimentStackedBar({ sentiment }: { sentiment: SentimentChart }) {
    return (
        <div
            // gap-0.5 over the card ground separates the segments, so adjacent
            // ones never read as one block when their hues are confused.
            className="flex h-3 w-full gap-0.5 overflow-hidden rounded-full bg-muted"
            role="img"
            aria-label={sentiment.ariaLabel}
        >
            {sentiment.segments.map(
                (seg) =>
                    seg.count > 0 && (
                        <div key={seg.key} className={SENTIMENT_COLOR[seg.key]} style={{ width: `${seg.percent}%` }} />
                    ),
            )}
        </div>
    );
}

function SentimentLegend({ sentiment }: { sentiment: SentimentChart }) {
    return (
        <div className="flex items-center gap-4 text-xs text-muted-foreground">
            {sentiment.segments.map((seg) => (
                <LegendItem key={seg.key} sentiment={seg.key} label={seg.label} count={seg.count} />
            ))}
        </div>
    );
}

function LegendItem({
    sentiment,
    label,
    count,
}: {
    sentiment: keyof typeof SENTIMENT_ICON;
    label: string;
    count: number;
}) {
    const { Icon, text } = SENTIMENT_ICON[sentiment];
    return (
        <div className="flex items-center gap-1.5">
            <Icon className={`h-3.5 w-3.5 ${text}`} aria-hidden="true" />
            <span>{label}</span>
            <span className="tabular-nums">{count}</span>
        </div>
    );
}
