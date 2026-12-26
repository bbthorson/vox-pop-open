import { markEnrichmentPending } from './enrichment-pending-flag.js';
import { logger } from './logger.js';
import { replyAppEnrichmentService } from './ports/bindings.js';
import { runReplyEnrichment } from './reply-enrichment.js';

/**
 * Producer side of the reply-enrichment pipeline (tech-debt #8, archived to
 * `docs/archive/tech-debt-resolved-2026H1.md`).
 *
 * Was a deliberate no-op from F3 until 2026-07-20. Two things unblocked it:
 * Antiphony's enrichment service went live (so a transcript can actually
 * exist), and reading Antiphony's webhook spec established that the pull path
 * is authoritative and permanent — so this was built without waiting for the
 * webhook. The webhook now exists (`adapters/inbound/rest/antiphony-webhook.ts`)
 * and calls the same `runReplyEnrichment` when the transcript settles, which is
 * what makes the optimistic attempt below cheap to lose. It finds the reply
 * through the `pending` marker written here. See `reply-enrichment.ts` for the
 * reasoning in full.
 *
 * **What this does NOT do: wait.** At the create seam the transcript is always
 * `pending` — the post id comes back from Antiphony the instant the post is
 * written, long before audio processing finishes. Blocking or polling here
 * would hold a Cloud Run request open for the length of a transcription job, on
 * the response path of a user-facing write, to win a few seconds against a
 * sweep that has to exist anyway. So this marks the reply as awaiting
 * enrichment and takes one cheap optimistic shot.
 *
 * The `pending` marker is the load-bearing part: it is what makes a reply
 * *findable* later. Without it a dropped enrichment is invisible.
 */

interface EnrichmentQueueInput {
    /** The reply post's id (Antiphony's `POST /api/v1/posts` response). */
    postId: string;
    /** The parent (prompt or reply) this post answers, by `at://` uri. */
    parentUri: string;
    /** The reply's author (Antiphony's opaque `authorId`). */
    authorId: string;
}

export async function enqueueReplyEnrichment(input: EnrichmentQueueInput): Promise<void> {
    const { postId } = input;

    // Mark first. If the optimistic attempt below throws, or the instance dies
    // mid-call, the reply is still on the books as needing enrichment.
    //
    // `aiAttemptedAt` is seeded here even though nothing has been attempted yet,
    // because the sweep's query orders by it — and in Firestore, ordering by a
    // field silently EXCLUDES documents that lack it. An unseeded doc would be
    // invisible to the sweep forever, which is precisely the "pending with
    // nothing to notice it" failure the sweep exists to prevent.
    await replyAppEnrichmentService.update(postId, {
        aiStatus: 'pending',
        aiAttemptedAt: new Date(),
    });
    // After the row, so a sweep that clears the marker first still sees one or
    // the other (`worker.ts` § runPendingEnrichment).
    await markEnrichmentPending();

    // Optimistic single attempt — no retry, no poll. Expected to return
    // `pending` almost every time; it pays off only for a short reply that
    // Antiphony happened to finish fast. `runReplyEnrichment` is idempotent, so
    // a wasted attempt costs one upstream GET.
    try {
        const outcome = await runReplyEnrichment(postId);
        logger.info({ postId, outcome: outcome.status }, '[enrichment-queue] initial attempt');
    } catch (err) {
        logger.error({ err, postId }, '[enrichment-queue] initial attempt threw');
    }
}
