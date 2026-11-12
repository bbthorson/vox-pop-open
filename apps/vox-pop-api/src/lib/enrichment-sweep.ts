import { logger } from './logger.js';
import { replyAppEnrichmentService } from './ports/bindings.js';
import { runReplyEnrichment, type EnrichmentOutcome, type RunOptions } from './reply-enrichment.js';

/**
 * The reply-enrichment reconciliation sweep (tech-debt #8, archived to
 * `docs/archive/tech-debt-resolved-2026H1.md`).
 *
 * ## Why this exists — it is the guarantee, not an optimization
 *
 * `enqueueReplyEnrichment` fires at the create seam, where the transcript is
 * `pending` essentially every time (Antiphony returns the post id long before
 * audio processing finishes). So without this sweep almost nothing is ever
 * scored, and a reply whose enrichment is dropped stays `pending` forever with
 * nothing to notice it.
 *
 * That failure mode is the one this codebase keeps shipping — correct code with
 * absent data and no error (see the #9 / #12 entries in
 * `docs/archive/tech-debt-resolved-2026H1.md`). A sweep is how the pipeline
 * gets an actual guarantee rather than a best effort.
 *
 * Antiphony's own webhook spec agrees the sweep is permanent: *"Not a
 * replacement for the reconciliation sweep … They cover different failures;
 * both are wanted."* The webhook now exists (`POST /api/v1/webhooks/antiphony`,
 * `adapters/inbound/rest/antiphony-webhook.ts`) and relieves *latency* here —
 * it does not replace this. Its delivery is at most three attempts with no
 * redelivery, so an event lost to a deploy or an outage is caught only by this
 * pass. **Do not tighten the interval to make up for a slow push path**; fix
 * the push path.
 *
 * ## Trigger
 *
 * Cloud Scheduler → `POST /api/v1/system/enrichment/sweep` (system-auth). The
 * BFF is Cloud Run and `requireSystemAuth()` already fronts a dozen `/system/*`
 * routes, so this needs no new infrastructure concept — see the #8 entry in
 * that same archive for why that beat a scheduled Cloud Function (which would
 * have put the trigger in `functions/` while the logic lives here, dragging in
 * Architecture Drift #1).
 */

/**
 * How many pending replies one sweep pass claims. Bounded because this runs on
 * a Cloud Run request: the pass must finish well inside the request timeout, and
 * a pass that tried to drain an unbounded backlog would be killed halfway with
 * no record of how far it got. Draining a large backlog is the *scheduler's*
 * job — successive passes, each one cheap.
 */
export const SWEEP_BATCH_SIZE = 100;

/**
 * Enrichment attempts in flight at once. Each is one Antiphony GET plus (when
 * the transcript is ready) one Clef call, so this is the knob that trades
 * pass duration against upstream pressure. Deliberately modest — the sweep is
 * background work and must never be the reason a user-facing Antiphony read
 * gets rate-limited.
 */
const SWEEP_CONCURRENCY = 5;

interface SweepResult {
    /** Records claimed from the queue this pass. */
    examined: number;
    /** Newly scored and written by THIS pass. */
    scored: number;
    /**
     * Found already `complete` — another trigger got there first. Counted
     * separately from `scored` on purpose: these counters are the signal an
     * operator uses to spot a stuck pipeline, so folding "already done" into
     * "work I did" would make the one metric that detects trouble the one that
     * overstates success.
     */
    alreadyComplete: number;
    /** Transcript still not ready — will be retried next pass. */
    stillPending: number;
    /** Terminal: no transcript is coming (Antiphony failed/skipped/not-requested). */
    unavailable: number;
    /** Attempt failed; retryable, stays in the queue. */
    errors: number;
    /** Scoring is not configured (no `AI` binding) — nothing was written. */
    notConfigured: number;
    /**
     * Skipped because the prompt author isn't on `creator_pro`. Terminal for
     * now: the record moves to `aiStatus: 'gated'`, which takes it out of this
     * queue (the query claims `'pending'` only), so a free account's replies
     * cost one sweep visit each rather than one per pass forever.
     *
     * Counted separately from `unavailable` because it means something an
     * operator can act on — these are replies an upgrade would unlock — whereas
     * `unavailable` is a dead end no purchase fixes.
     */
    gated: number;
    /** Wall-clock duration of the pass, for tuning the schedule interval. */
    durationMs: number;
}

/** Run `fn` over `items` with a fixed concurrency ceiling, preserving nothing. */
async function mapWithConcurrency<T, R>(
    items: T[],
    concurrency: number,
    fn: (item: T) => Promise<R>,
): Promise<R[]> {
    const results: R[] = [];
    let next = 0;
    const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
        // Each worker pulls the next index rather than taking a fixed slice, so
        // one slow record doesn't leave its worker's remaining share unstarted.
        while (next < items.length) {
            const i = next++;
            results.push(await fn(items[i]!));
        }
    });
    await Promise.all(workers);
    return results;
}

interface SweepOptions extends RunOptions {
    /** Override the batch size (tests, or a manual drain). */
    limit?: number;
    /** Override the concurrency ceiling. */
    concurrency?: number;
}

/**
 * One reconciliation pass: claim the least-recently-attempted `pending`
 * enrichments and re-run each one.
 *
 * Never throws for a single record's failure — one bad reply must not abort the
 * pass and strand the rest. Per-record failures are counted and logged, and the
 * record stays `pending` so the next pass retries it.
 *
 * ## Known limitation: no lease, so overlapping passes duplicate work
 *
 * `listByAiStatus` is a plain query, not a claim. If a pass outruns the schedule
 * interval, the next one selects the same records and scores them twice —
 * duplicate scoring spend, and the later write wins with a possibly different
 * score for the same transcript.
 *
 * Accepted for now, deliberately: the Cloud Scheduler job's attempt deadline
 * (300s) is half its interval (600s), so overlap requires a pass that has
 * already been abandoned. The fix, if this ever bites, is a claim marker —
 * transition to an `in-progress` status with a stale-claim timeout, so the query
 * skips records another pass is holding. Don't reach for that until the
 * `durationMs` in the pass log actually approaches the interval.
 */
export async function runEnrichmentSweep(opts: SweepOptions = {}): Promise<SweepResult> {
    const startedAt = Date.now();
    const limit = opts.limit ?? SWEEP_BATCH_SIZE;
    const concurrency = opts.concurrency ?? SWEEP_CONCURRENCY;

    const pending = await replyAppEnrichmentService.listByAiStatus('pending', limit);

    const result: SweepResult = {
        examined: pending.length,
        scored: 0,
        alreadyComplete: 0,
        stillPending: 0,
        unavailable: 0,
        errors: 0,
        notConfigured: 0,
        gated: 0,
        durationMs: 0,
    };

    if (pending.length === 0) {
        result.durationMs = Date.now() - startedAt;
        return result;
    }

    const outcomes = await mapWithConcurrency(pending, concurrency, async (record) => {
        try {
            return await runReplyEnrichment(record.id, { scorer: opts.scorer, force: opts.force });
        } catch (err) {
            // `runReplyEnrichment` returns outcomes rather than throwing for
            // expected failures, so reaching here means something genuinely
            // unexpected. Contain it to this record.
            logger.error({ err, postId: record.id }, '[enrichment-sweep] attempt threw');
            return { status: 'error', message: 'attempt threw' } satisfies EnrichmentOutcome;
        }
    });

    for (const outcome of outcomes) {
        switch (outcome.status) {
            case 'scored':
                result.scored++;
                break;
            case 'pending':
                result.stillPending++;
                break;
            case 'unavailable':
                result.unavailable++;
                break;
            case 'not-configured':
                result.notConfigured++;
                break;
            case 'gated':
                result.gated++;
                break;
            case 'error':
                result.errors++;
                break;
            case 'already-complete':
                // Raced with another trigger (the create seam, or an overlapping
                // pass) that scored it first. Not an error — the queue is
                // eventually consistent by design — but not this pass's work
                // either, so it gets its own counter.
                result.alreadyComplete++;
                break;
        }
    }

    result.durationMs = Date.now() - startedAt;

    // `notConfigured` on a full batch means the deployment is missing
    // a scorer (the `AI` binding) and every pass is burning a query for nothing —
    // worth a loud line, since the symptom is otherwise just "nothing gets
    // scored", which looks identical to "no replies yet".
    if (result.notConfigured > 0) {
        logger.warn(result, '[enrichment-sweep] scoring not configured; no records were written');
    } else {
        logger.info(result, '[enrichment-sweep] pass complete');
    }

    return result;
}
