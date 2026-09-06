import type { PromptView } from 'shared/types/views';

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
