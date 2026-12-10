import { AntiphonyPostViewSchema, postIdFromUri, type AntiphonyPostView } from './antiphony-post-view.js';
import { callAntiphonyJson } from './antiphony-client.js';
import { logger } from './logger.js';
import {
    deletePostAppState,
    loadUserProfile,
    readReplyEnrichmentCreatedAt,
    replyAppEnrichmentService,
} from './ports/bindings.js';
import { activeReplyScorer, type ReplyScorer } from './reply-scorer.js';

/**
 * The Vox Pop reply-enrichment consumer (tech-debt #8, archived to
 * `docs/archive/tech-debt-resolved-2026H1.md`), built PULL-FIRST.
 *
 * ## Why pull, when there is a webhook
 *
 * Antiphony sends a stage-settled webhook (`specs/enrichment-webhooks.md` in
 * `bbthorson/antiphony`), received at `POST /api/v1/webhooks/antiphony`
 * (`adapters/inbound/rest/antiphony-webhook.ts`). This was built before that
 * existed, and the webhook does not replace it — the spec designates the pull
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
 * the create seam, the sweep, the webhook — just calls it. **The webhook swaps
 * the trigger, not the logic**: its handler verifies the ES256 signature, then calls this
 * with the `postId` it carried, for a `transcribe` settle on a reply that is
 * already in the pipeline.
 *
 * This is also why the handler does not consume the webhook's `status` field as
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
    | { status: 'unavailable'; reason: 'failed' | 'skipped' | 'not-requested' | 'not-found' }
    /** Already enriched; nothing to do. Terminal unless forced. */
    | { status: 'already-complete' }
    /** Scoring is not configured in this deployment. Nothing written. */
    | { status: 'not-configured' }
    /**
     * The prompt author is not on a paid tier, so scoring was not attempted.
     * Terminal until the account upgrades — see `resolveOwnerTier` below.
     */
    | { status: 'gated' }
    /** Something broke. Retryable — the sweep will pick it up again. */
    | { status: 'error'; message: string };

export interface RunOptions {
    /** Re-score even if the record is already `complete` (recompute path). */
    force?: boolean;
    /** Injected for tests. */
    scorer?: ReplyScorer;
}

/**
 * Resolve the account that will be *charged* for scoring this post, and return
 * its tier.
 *
 * The payer is the **prompt author** — the reply's recipient, whose inbox the
 * enrichment appears in — not the replier. A listener leaving a voice reply has
 * usually never heard of Vox Pop and certainly isn't paying for it; billing the
 * scoring to them would mean nobody's gate ever applies. This is the same actor
 * `reply-ownership.ts` resolves for the app-action writers, and for the same
 * reason: `viewer.isAuthor` on a reply means "is the viewer the replier", which
 * is the wrong person for anything the prompt owner owns.
 *
 * Returns `'free'` on every ambiguity — a malformed reply with no thread root, a
 * root we can't read, a missing profile. This is the one direction where being
 * wrong is expensive in the *other* sense (a paid account silently not getting
 * enrichment), so the failures are logged loudly. But defaulting to `'free'` is
 * still correct: the alternative is a resolution bug that quietly scores every
 * reply in the product, which is the exact cost this gate exists to stop.
 */
async function resolveOwnerTier(post: AntiphonyPostView): Promise<'free' | 'creator_pro'> {
    let ownerUid = post.authorId;

    if (post.kind === 'reply') {
        const rootUri = post.record.reply?.root?.uri;
        if (!rootUri) {
            logger.error(
                { postId: postIdFromUri(post.uri) },
                '[reply-enrichment] reply has no thread root; cannot resolve payer, treating as free',
            );
            return 'free';
        }

        const rootId = postIdFromUri(rootUri);
        const root = await callAntiphonyJson<unknown>(null, 'GET', `/api/v1/posts/${rootId}`);
        const parsedRoot = root.ok ? AntiphonyPostViewSchema.safeParse(root.data) : null;
        if (!parsedRoot?.success) {
            logger.error(
                { postId: postIdFromUri(post.uri), rootId, status: root.status },
                '[reply-enrichment] could not read thread root; cannot resolve payer, treating as free',
            );
            return 'free';
        }
        ownerUid = parsedRoot.data.authorId;
    }

    // Same normalisation as `require-tier.ts` and telephony's `resolveViewer`:
    // a missing profile or a legacy doc without the field reads as free.
    const profile = await loadUserProfile(ownerUid);
    return profile?.tier ?? 'free';
}

/** Flatten a timed transcript to the plain text the scorer wants. */
function transcriptText(post: AntiphonyPostView): string {
    const t = post.embed?.transcript;
    if (!t) return '';
    // `text` is the concatenated rollup Antiphony provides for consumers that
    // don't need timing; fall back to joining segments when it's absent.
    return (t.text ?? t.segments.map((s) => s.text).join(' ')).trim();
}

/** Longest failure reason stored; a model error can carry a whole response body. */
const MAX_AI_ERROR_LENGTH = 300;

/**
 * How long after Vox Pop first records a reply an Antiphony 404 can still be
 * propagation lag. Past it, the post is not there.
 */
export const NOT_FOUND_GRACE_MS = 60 * 60 * 1000;

/**
 * Record why a retryable attempt failed, and report it. `aiStatus` stays
 * `pending` — the sweep retries it — but the reason is now visible.
 *
 * Before this, a retryable failure wrote nothing, so a reply whose scoring
 * failed on every pass was indistinguishable from one waiting on a transcript:
 * the admin console showed it as "awaiting enrichment", and because the sweep
 * re-stamps `aiAttemptedAt` each pass it never aged into "stuck" either. That
 * is how a scorer that failed every call went unnoticed (2026-10).
 *
 * The write is best-effort: failing to record the reason must not turn a
 * retryable outcome into a thrown one.
 */
async function recordRetryable(postId: string, reason: string): Promise<EnrichmentOutcome> {
    const aiError = `Retrying: ${reason}`.slice(0, MAX_AI_ERROR_LENGTH);
    try {
        await replyAppEnrichmentService.update(postId, { aiError });
    } catch (err) {
        logger.error({ err, postId }, '[reply-enrichment] could not record the failure reason');
    }
    return { status: 'error', message: reason };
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
    // Gate BEFORE doing any work: an unconfigured deployment should leave the
    // record untouched at `pending`, so that enabling a scorer later lets the
    // sweep pick these up rather than finding them wrongly marked terminal.
    const scorer = opts.scorer ?? activeReplyScorer();
    if (!scorer) {
        logger.warn({ postId }, '[reply-enrichment] no scorer configured (Workers AI binding not bound); skipping');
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
    //
    // The same write clears the previous attempt's failure reason, so a
    // `pending` record's `aiError` always describes the LATEST attempt: set
    // means "the last try failed and will be retried", which is what the admin
    // console's "Retrying after failure" count and the Ops queue read.
    await replyAppEnrichmentService.update(postId, { aiAttemptedAt: new Date(), aiError: null });

    const result = await callAntiphonyJson<unknown>(null, 'GET', `/api/v1/posts/${encodeURIComponent(postId)}`);
    if (!result.ok) {
        if (result.deleted) {
            // Authoritative 410 POST_DELETED tombstone from Antiphony: this
            // reply is permanently gone, so drop the enrichment row rather than
            // retrying it on every sweep forever.
            await deletePostAppState([postId]);
            logger.info({ postId }, '[reply-enrichment] post deleted upstream; cleared enrichment row');
            return { status: 'unavailable', reason: 'not-requested' };
        }
        const message = result.errorBody?.error.message ?? 'upstream read failed';
        // A 404 right after create is what propagation lag looks like, so it
        // stays retryable inside the grace window. Past it, the post is not at
        // Antiphony: a record carried over from the Firestore era, or one whose
        // post never landed. Retrying that forever (the old behaviour) re-read
        // it every sweep and logged an error each time, indefinitely.
        //
        // Marked terminal, NOT deleted the way a 410 is. A 404 is not a
        // tombstone: an Antiphony misconfiguration (the wrong base URL or
        // tenant) answers 404 for every post, and deleting on it would wipe
        // every creator's notes in one sweep. `error` takes the record out of
        // the sweep and lists it on the admin Ops screen, where deleting it is
        // an operator's reviewed step (`scripts/prune-orphan-enrichments.ts`).
        if (result.status === 404) {
            const firstSeen = await readReplyEnrichmentCreatedAt(postId);
            if (firstSeen && Date.now() - firstSeen.getTime() > NOT_FOUND_GRACE_MS) {
                logger.warn({ postId }, '[reply-enrichment] post not found at Antiphony past the grace window; marked error');
                await replyAppEnrichmentService.update(postId, {
                    aiStatus: 'error',
                    aiError: `Post not found at Antiphony (404): ${message}`.slice(0, MAX_AI_ERROR_LENGTH),
                });
                return { status: 'unavailable', reason: 'not-found' };
            }
        }
        logger.error({ postId, status: result.status, message }, '[reply-enrichment] post read failed');
        return recordRetryable(postId, `post read failed (Antiphony ${result.status}): ${message}`);
    }

    const parsed = AntiphonyPostViewSchema.safeParse(result.data);
    if (!parsed.success) {
        logger.error({ postId, err: parsed.error }, '[reply-enrichment] post view failed validation');
        return recordRetryable(postId, 'post view failed validation');
    }
    const post = parsed.data;

    const stage = post.embed?.processing?.transcribe;
    if (stage === undefined) {
        // The post never opted into transcription. True for every reply created
        // before the opt-in landed in `reply-creation.ts`. Nothing in this repo
        // backfills them: no job re-requests transcription for replies, so
        // they stay here. (An author can ask for a PROMPT's transcript with
        // `POST /api/v1/prompts/{postId}/transcribe`; that route is prompts
        // only, and replies have no equivalent.) Antiphony's own
        // `PATCH /api/v1/posts/{id}` with `{ processing: { transcribe: true } }`
        // is how a future backfill would do it.
        //
        // Recorded as terminal, NOT left at `pending`. Leaving it pending would
        // park the record in the sweep's queue permanently: every pass would
        // re-read it from Antiphony and rewrite `aiAttemptedAt`, forever, while
        // consuming a slot in the bounded batch. A future backfill would re-open
        // these by requesting the stage and rewriting `aiStatus: 'pending'`, so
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
        return recordRetryable(postId, 'transcript ready but empty');
    }

    // ---- The tier gate (`enrichment.ai-metadata`) --------------------------
    //
    // Placed HERE, immediately before the only expensive call in the function,
    // rather than at the top. Everything above is a Firestore read, an
    // Antiphony read, and a status check — cheap, and all of it is needed to
    // decide anything at all. The `compute_cost` rationale is about the LLM
    // call, so that is precisely what this skips.
    //
    // It is deliberately AFTER the transcript check: a paid account and a free
    // one should reach the same terminal state for a post that can never be
    // scored, so that upgrading doesn't inherit a queue of posts marked `gated`
    // that were actually broken.
    //
    // Note this runs even when `opts.scorer` is injected. An injected scorer
    // skips `activeReplyScorer()` — that check is about deployment config,
    // which a test supplying its own scorer has legitimately satisfied — but it
    // must NOT turn off the gate. A gate that every test-shaped path skips is a
    // gate whose absence no test can notice, and this one guards a bill.
    const ownerTier = await resolveOwnerTier(post);
    if (ownerTier !== 'creator_pro') {
        // Terminal, and recorded — NOT left at `pending`. Two reasons: the
        // sweep would otherwise re-read this post on every pass forever (its
        // query claims `'pending'` only), and the client cannot tell "your plan
        // doesn't include this" from "still processing" without a distinct
        // status. An absent field with no signal renders as a blank where an
        // upsell belongs.
        //
        // Recoverable: `runReplyEnrichment(postId, { force: true })` scores it
        // after an upgrade. Nothing does that automatically yet — see
        // `docs/features/enrichment-ai-metadata.md` on the backfill.
        await replyAppEnrichmentService.update(postId, {
            aiStatus: 'gated',
            aiError: 'AI enrichment requires Creator Pro',
        });
        logger.info({ postId }, '[reply-enrichment] skipped — owner is not creator_pro');
        return { status: 'gated' };
    }

    let score;
    try {
        score = await scorer.score(transcript);
    } catch (err) {
        logger.error({ err, postId }, '[reply-enrichment] scoring failed');
        // Left retryable on purpose: a transient model failure shouldn't
        // permanently mark a perfectly good reply as unscoreable.
        const detail = err instanceof Error ? err.message : String(err);
        return recordRetryable(postId, `scoring failed: ${detail}`);
    }

    // `aiSummary` and `aiLabels` are not written: the Clef scorer produces
    // decisions, not text (see `reply-scorer.ts`). A re-score leaves any summary
    // an older scorer wrote in place rather than clearing it.
    await replyAppEnrichmentService.update(postId, {
        aiStatus: 'complete',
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
