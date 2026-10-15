import type { PromptView } from './views';

/**
 * Display rules for the prompt performance panel's reach section.
 * `specs/prompt-reach-analytics.md` § 10.
 *
 * Pure and separate from the component because all three rules are judgement
 * calls about how a number should be read, and a judgement call that lives
 * inside JSX cannot be tested or argued with.
 */

/**
 * Below this many views, the panel shows counts but no reply rate.
 *
 * A rate on a small n is a lie with a decimal point: "33% reply rate" off three
 * views and one reply will be acted on, and it should not be. The floor is a
 * starting guess (the spec's § 14 flags it for revisiting against the real
 * distribution of views-per-prompt) — but some floor has to exist, because the
 * alternative is shipping a number that is most confident exactly when it is
 * least reliable.
 */
export const REPLY_RATE_MIN_VIEWS = 25;

export type ReachSummary =
    | {
          /**
           * Reach happened and was never recorded. Every prompt published before
           * the counters existed is here, permanently — there is no backfill and
           * no historical source to build one from.
           */
          state: 'untracked';
      }
    | {
          state: 'tracked';
          views: number;
          /** Absent until phase 2 sends listen beacons; the tile hides rather than showing a dash. */
          listens?: number;
          replies: number;
          /** `null` below `REPLY_RATE_MIN_VIEWS` — see the constant. */
          replyRate: number | null;
          /** The sentence under the numbers. `null` when the rate says it better. */
          note: string | null;
      };

/**
 * Which of the two diagnoses this prompt supports — which is the entire point
 * of the feature, so it is stated in the copy rather than left to inference:
 *
 *   0 views, 0 replies    → a distribution problem. Nobody has seen it.
 *   240 views, 0 replies  → a prompt problem. They saw it and did not answer.
 *
 * Those have opposite remedies (reshare vs. rewrite), and a reply count alone
 * cannot tell them apart. That is what the denominator buys.
 */
export function summarizeReach(prompt: Pick<PromptView, 'analytics' | 'replyCount'>): ReachSummary {
    const views = prompt.analytics?.views;
    const listens = prompt.analytics?.listens;
    const replies = prompt.replyCount ?? 0;

    // Absent counters plus replies that demonstrably happened means this prompt
    // predates tracking. Rendering "0 views" beside "12 replies" would be an
    // obvious falsehood sitting next to its own refutation, so say the true
    // thing instead. Absent counters with no replies is just a prompt nothing
    // has happened to yet, which "0" describes correctly.
    if (views === undefined && replies > 0) return { state: 'untracked' };

    const seen = views ?? 0;

    if (seen === 0) {
        return {
            state: 'tracked',
            views: 0,
            listens,
            replies,
            replyRate: null,
            note: 'No views yet — share the link to put it in front of people.',
        };
    }

    if (seen < REPLY_RATE_MIN_VIEWS) {
        return {
            state: 'tracked',
            views: seen,
            listens,
            replies,
            replyRate: null,
            note: `Too few views to read a reply rate yet (needs ${REPLY_RATE_MIN_VIEWS}).`,
        };
    }

    const replyRate = replies / seen;
    return {
        state: 'tracked',
        views: seen,
        listens,
        replies,
        replyRate,
        note:
            replies === 0
                ? 'People are seeing this prompt and not answering it — the ask may need rewording.'
                : null,
    };
}

/** `0.0512` → `"5%"`. One decimal below 10% so a small-but-real rate is not rounded to nothing. */
export function formatReplyRate(rate: number): string {
    const pct = rate * 100;
    return pct < 10 ? `${pct.toFixed(1)}%` : `${Math.round(pct)}%`;
}

// ── Engagement & sentiment ────────────────────────────────────────────────


/**
 * Which state the prompt performance panel's engagement and sentiment sections
 * are in — the F4 rollup the BFF aggregates from per-reply AI scores.
 *
 * Pure and separate from the component for the same reason as `summarizeReach`: the
 * copy for each state is a claim about the account, and the two empty states
 * must never be confused. "Replies are scored when AI enrichment completes" is
 * true of a pending reply and a lie to a free account, where nothing is coming
 * (`docs/features/dashboard-prompt-analytics.md`).
 *
 *   scored  → at least one reply has a score; show the numbers.
 *   gated   → nothing scored, nothing coming: the owner's plan does not score
 *             replies. Show the upsell.
 *   pending → nothing scored yet, but some replies are on their way.
 *   empty   → nothing to say: no replies, or none that could be scored (too
 *             short, failed, or older than the rollup and not yet backfilled).
 */
export type EngagementState = 'scored' | 'gated' | 'pending' | 'empty';

export function engagementState(prompt: Pick<PromptView, 'analytics'>): EngagementState {
    const enrichment = prompt.analytics?.enrichment;
    if (!enrichment) return 'empty';
    if (enrichment.scored > 0) return 'scored';
    // Pending wins over gated: a reply that is still being scored will produce
    // a number, so promising one is honest. Mixed gated + pending happens only
    // around an upgrade, and the upgrade is the thing that is now true.
    if (enrichment.pending > 0) return 'pending';
    if (enrichment.gated > 0) return 'gated';
    return 'empty';
}

// ── Wire → analytics ──────────────────────────────────────────────────────

/**
 * The reach + engagement fields as they arrive on the BFF's prompt summary
 * (`AntiphonyPromptSummary`). Structural, so web's adapter and the mobile wire
 * mirror both satisfy it without importing the BFF's schema.
 */
export interface PromptAnalyticsWire {
    views?: number;
    listens?: number;
    engagement?: {
        avgEngagementScore: number | null;
        sentimentBreakdown: { positive: number; neutral: number; negative: number };
        scored: number;
        pending: number;
        gated: number;
    };
}

/**
 * Wire fields → `PromptView['analytics']`, the shape the helpers above read.
 *
 * The whole object stays undefined when nothing has been observed, so a prompt
 * that predates the counters renders "not tracked" rather than a zero it never
 * earned (see `summarizeReach`).
 */
export function promptAnalyticsFromWire(v: PromptAnalyticsWire): PromptView['analytics'] {
    const { views, listens, engagement } = v;
    if (views === undefined && listens === undefined && engagement === undefined) return undefined;
    return {
        views,
        listens,
        ...(engagement && {
            avgEngagementScore: engagement.avgEngagementScore,
            sentimentBreakdown: engagement.sentimentBreakdown,
            enrichment: {
                scored: engagement.scored,
                pending: engagement.pending,
                gated: engagement.gated,
            },
        }),
    };
}

// ── Panel view-model ──────────────────────────────────────────────────────

export type SentimentKey = 'positive' | 'neutral' | 'negative';

export interface SentimentSegment {
    key: SentimentKey;
    label: string;
    count: number;
    /** 0–100 share of the scored replies. */
    percent: number;
}

export type SentimentSection =
    | { kind: 'chart'; segments: SentimentSegment[]; ariaLabel: string }
    /** Nothing scored and nothing coming: the owner's plan does not score replies. */
    | { kind: 'gated' }
    | { kind: 'empty'; message: string };

export type ReachSection =
    | { kind: 'untracked'; message: string }
    | {
          kind: 'tracked';
          /** `value: null` is "unknown" — render a dash, never "0". */
          stats: Array<{ label: string; value: string | null }>;
          note: string | null;
      };

export interface PromptPerformance {
    reach: ReachSection;
    summary: {
        replies: number;
        /** `"7.5 / 10"`, or `null` when no reply is scored. */
        avgEngagement: string | null;
        /** Why `avgEngagement` is empty. Never the "pending" copy for a gated account. */
        avgEngagementHint: string | undefined;
    };
    sentiment: SentimentSection;
}

/**
 * Everything the prompt-performance screens print, as data.
 *
 * apps/web and apps/mobile render this with different components, but the
 * numbers, the empty states and every sentence come from here — so the two
 * dashboards cannot disagree about what "no sentiment data yet" means for a
 * gated account, or when a reply rate is too thin to show.
 */
export function describePromptPerformance(prompt: Pick<PromptView, 'analytics' | 'replyCount'>): PromptPerformance {
    const reach = summarizeReach(prompt);
    const scoring = engagementState(prompt);
    const avg = prompt.analytics?.avgEngagementScore;
    const breakdown = prompt.analytics?.sentimentBreakdown;

    const reachSection: ReachSection =
        reach.state === 'untracked'
            ? {
                  kind: 'untracked',
                  message:
                      'Not tracked — this prompt was published before view counting existed. New prompts, and any new views of this one, are counted from now on.',
              }
            : {
                  kind: 'tracked',
                  stats: [
                      { label: 'Views', value: String(reach.views) },
                      ...(reach.listens !== undefined ? [{ label: 'Listens', value: String(reach.listens) }] : []),
                      // Unknown, not "0%": below the floor we do not know the rate.
                      { label: 'Reply rate', value: reach.replyRate === null ? null : formatReplyRate(reach.replyRate) },
                  ],
                  note: reach.note,
              };

    const total = breakdown ? breakdown.positive + breakdown.neutral + breakdown.negative : 0;
    let sentiment: SentimentSection;
    if (breakdown && total > 0) {
        const seg = (key: SentimentKey, label: string): SentimentSegment => ({
            key,
            label,
            count: breakdown[key],
            percent: (breakdown[key] / total) * 100,
        });
        sentiment = {
            kind: 'chart',
            segments: [seg('positive', 'Positive'), seg('neutral', 'Neutral'), seg('negative', 'Negative')],
            ariaLabel: `Sentiment breakdown: ${breakdown.positive} positive, ${breakdown.neutral} neutral, ${breakdown.negative} negative`,
        };
    } else if (scoring === 'gated') {
        sentiment = { kind: 'gated' };
    } else {
        sentiment = {
            kind: 'empty',
            message:
                scoring === 'pending'
                    ? 'No sentiment data yet. Replies are scored when AI enrichment completes.'
                    : 'No sentiment data yet.',
        };
    }

    return {
        reach: reachSection,
        summary: {
            replies: prompt.replyCount ?? 0,
            avgEngagement: avg != null ? `${avg.toFixed(1)} / 10` : null,
            avgEngagementHint:
                avg != null
                    ? undefined
                    : scoring === 'gated'
                      ? 'Not included in your plan'
                      : scoring === 'pending'
                        ? 'Scoring replies…'
                        : 'No scored replies yet',
        },
        sentiment,
    };
}
