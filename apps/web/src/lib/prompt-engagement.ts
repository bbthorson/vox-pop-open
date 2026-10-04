import type { PromptView } from 'shared/types/views';

/**
 * Which state the prompt performance panel's engagement and sentiment sections
 * are in — the F4 rollup the BFF aggregates from per-reply AI scores.
 *
 * Pure and separate from the component for the reason `prompt-reach.ts` is: the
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
