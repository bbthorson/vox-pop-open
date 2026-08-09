import { AntiphonyPostViewSchema, type AntiphonyPostView } from './antiphony-post-view.js';
import { callAntiphonyJson } from './antiphony-client.js';
import { logger } from './logger.js';
import { replyAppEnrichmentService } from '../adapters/outbound/firebase/reply-app-enrichment-service.js';
import { geminiReplyScorer, scoringConfigured, type ReplyScorer } from './reply-scorer.js';

/**
 * The Vox Pop reply-enrichment consumer (tech-debt #8, archived to
 * `docs/archive/tech-debt-resolved-2026H1.md`), built PULL-FIRST.
 *
 * ## Why pull, when a webhook is coming
 *
 * Antiphony has a stage-settled webhook spec'd (`specs/enrichment-webhooks.md`
 * in `bbthorson/antiphony`) but NOT built. That doesn't block this, and waiting
 * for it would have been the wrong call anyway — the spec designates the pull
 * path permanent:
 *
 *   "The authoritative record of enrichment state is the post's `processing`
 *    map ... The webhook is a latency optimization over that pull state —
 *    never a second source of truth."
 *
 *   "Not a replacement for the reconciliation sweep ... They cover different
 *    failures; both are wanted."
 *
 * Delivery is best-effort, so a receiver that trusted the webhook alone would
 * silently drop enrichments. `runReplyEnrichment` below is therefore the whole
 * job, expressed as a function of a post id and nothing else. Every trigger —
 * the create seam today, a sweep, a webhook later — just calls it. **The
 * webhook, when it lands, swaps the trigger, not the logic**: its handler
 * verifies the HMAC, then calls this with the `postId` it carried.
 *
 * This is also why the handler must not consume the webhook's `status` field as
 * data: it re-reads the post. A payload is a hint that something changed, and a
 * hint that arrives twice, out of order, or never must not produce three
 * different outcomes.
 *
 * ## Idempotency
 *
 * Safe to call any number of times for a post. It re-derives everything from
 * live state, and short-circuits when the record is already `complete` unless
 * `force` is set. `force` is the recompute path (Antiphony re-runs a stage and
 * the transcript legitimately changes) — matching the spec's "latest wins for
 * (postId, stage)" dedupe rule, which is deliberately NOT "ignore if seen".
 */

/**
 * What one enrichment attempt did. Returned rather than thrown so callers can
 * tell "come back later" apart from "this will never succeed" — the sweep needs
 * that distinction to avoid retrying dead posts forever.
 */
export type EnrichmentOutcome =
    /** Scored and written. Terminal. */
    | { status: 'scored' }
    /** Transcript isn't ready yet. NOT an error — retry later. */
    | { status: 'pending' }
    /** No transcript is coming (Antiphony failed or skipped the stage). Terminal. */
    | { status: 'unavailable'; reason: 'failed' | 'skipped' | 'not-requested' }
    /** Already enriched; nothing to do. Terminal unless forced. */
    | { status: 'already-complete' }
    /** Scoring is not configured in this deployment. Nothing written. */
    | { status: 'not-configured' }
    /** Something broke. Retryable — the sweep will pick it up again. */
    | { status: 'error'; message: string };

export interface RunOptions {
    /** Re-score even if the record is already `complete` (recompute path). */
    force?: boolean;
    /** Injected for tests. */
    scorer?: ReplyScorer;
}

/** Flatten a timed transcript to the plain text the scorer wants. */
function transcriptText(post: AntiphonyPostView): string {
    const t = post.embed?.transcript;
    if (!t) return '';
    // `text` is the concatenated rollup Antiphony provides for consumers that
    // don't need timing; fall back to joining segments when it's absent.
    return (t.text ?? t.segments.map((s) => s.text).join(' ')).trim();
}

/**
 * Read a post's current state, and if its transcript has landed, score it and
 * write the AI cluster to `enrichments/replies/items/{postId}`.
 *
 * Runs without a Hono context — the sweep has no inbound request to borrow one
 * from, and this must behave identically whichever trigger called it.
 */
export async function runReplyEnrichment(
    postId: string,
    opts: RunOptions = {},
): Promise<EnrichmentOutcome> {
    const scorer = opts.scorer ?? geminiReplyScorer;

    // Gate BEFORE doing any work: an unconfigured deployment should leave the
    // record untouched at `pending`, so that enabling a key later lets the
    // sweep pick these up rather than finding them wrongly marked terminal.
    if (!opts.scorer && !scoringConfigured()) {
        logger.warn({ postId }, '[reply-enrichment] GEMINI_API_KEY unset; skipping');
        return { status: 'not-configured' };
    }

    if (!opts.force) {
        const existing = await replyAppEnrichmentService.get(postId);
        if (existing?.aiStatus === 'complete') return { status: 'already-complete' };
    }

    // Stamp the attempt BEFORE doing any work, not after. This is what rotates
    // the record to the back of the sweep's least-recently-attempted queue, so
    // it must happen even when the attempt then fails, throws, or the instance
    // dies mid-call — otherwise one reply that reliably breaks would sit at the
    // head of the queue and starve every reply behind it. Cost is one write per
    // attempt, which is the price of a fair queue.
    await replyAppEnrichmentService.update(postId, { aiAttemptedAt: new Date() });

    const result = await callAntiphonyJson<unknown>(null, 'GET', `/api/v1/posts/${postId}`);
    if (!result.ok) {
        const message = result.errorBody?.error.message ?? 'upstream read failed';
        // A 404 is terminal in principle (the post is gone), but it is also what
        // a propagation lag looks like immediately after create. Reported as a
        // retryable error rather than special-cased, so a deleted post costs a
        // few wasted sweep passes instead of a race dropping a real enrichment.
        logger.error({ postId, status: result.status, message }, '[reply-enrichment] post read failed');
        return { status: 'error', message };
    }

    const parsed = AntiphonyPostViewSchema.safeParse(result.data);
    if (!parsed.success) {
        logger.error({ postId, err: parsed.error }, '[reply-enrichment] post view failed validation');
        return { status: 'error', message: 'post view failed validation' };
    }
    const post = parsed.data;

    const stage = post.embed?.processing?.transcribe;
    if (stage === undefined) {
        // The post never opted into transcription. True for every reply created
        // before the opt-in landed in `reply-creation.ts` — those need a
        // `PATCH /api/v1/posts/{id}` with `{ processing: { transcribe: true } }`
        // to backfill, which is the batch job this returns `not-requested` for.
        //
        // Recorded as terminal, NOT left at `pending`. Leaving it pending would
        // park the record in the sweep's queue permanently: every pass would
        // re-read it from Antiphony and rewrite `aiAttemptedAt`, forever, while
        // consuming a slot in the bounded batch. The backfill re-opens these by
        // PATCHing the post — and because it also rewrites `aiStatus: 'pending'`,
        // marking terminal here does not make the record unrecoverable.
        await replyAppEnrichmentService.update(postId, {
            aiStatus: 'skipped_too_short',
            aiError: 'Antiphony transcription was never requested for this post',
        });
        return { status: 'unavailable', reason: 'not-requested' };
    }
    if (stage === 'pending') return { status: 'pending' };
    if (stage === 'failed' || stage === 'skipped') {
        // Record the dead end so the UI can stop promising a completion that
        // isn't coming, and so the sweep doesn't re-read this post forever.
        // `skipped_too_short` is the closest existing enum value for a skipped
        // stage; Antiphony doesn't tell us WHY it skipped, so this is an
        // approximation, and the honest detail goes in `aiError`.
        await replyAppEnrichmentService.update(postId, {
            aiStatus: stage === 'failed' ? 'error' : 'skipped_too_short',
            aiError: `Antiphony transcription ${stage}`,
        });
        return { status: 'unavailable', reason: stage };
    }

    const transcript = transcriptText(post);
    if (!transcript) {
        // `ready` with no text is a contradiction — treat it as upstream weirdness
        // worth retrying rather than scoring an empty string into a real record.
        logger.error({ postId }, '[reply-enrichment] transcribe=ready but transcript is empty');
        return { status: 'error', message: 'transcript ready but empty' };
    }

    let score;
    try {
        score = await scorer.score(transcript);
    } catch (err) {
        logger.error({ err, postId }, '[reply-enrichment] scoring failed');
        // Left retryable on purpose: a transient Gemini failure shouldn't
        // permanently mark a perfectly good reply as unscoreable.
        return { status: 'error', message: 'scoring failed' };
    }

    await replyAppEnrichmentService.update(postId, {
        aiStatus: 'complete',
        aiSummary: score.summary || undefined,
        aiLabels: score.tags.length > 0 ? score.tags : undefined,
        sentiment: score.sentiment,
        energyLevel: score.energyLevel,
        engagementScore: score.engagementScore,
        // NOTE: `transcription` is deliberately NOT written. It's the fallback
        // slot for when Antiphony transcription is off, and `composeReplyViews`
        // reads Antiphony-first — copying the transcript here would create a
        // second copy that silently goes stale if the stage is ever re-run.
    });

    logger.info({ postId, sentiment: score.sentiment }, '[reply-enrichment] scored');
    return { status: 'scored' };
}
