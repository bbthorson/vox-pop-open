import { logger } from './logger.js';

/**
 * Stub for the F4-scoped async reply-enrichment pipeline (AI transcription,
 * sentiment, summary). Deliberately a no-op for F3 ("write ops") — this is
 * the producer-side seam so create-reply's write path is complete now and F4
 * only has to add a real consumer, not touch the write path again.
 *
 * Why not build the real pipeline here: the old Firestore-trigger consumer
 * (`functions/src/triggers/replies.ts::transcribeAndScore`) is dead on
 * arrival for Antiphony-backed replies — it fires on `replies/{id}` in this
 * project's Firestore, which no longer receives writes now that replies are
 * Antiphony posts. A real replacement needs two decisions this PR
 * deliberately doesn't make: where the F4 consumer lives (a `functions/`
 * HTTP trigger? inside `apps/vox-pop-api` itself? a new tier-2 service?) and
 * how it reads the audio bytes, which depends on the still-open
 * "audio storage + signing ownership" decision in
 * `specs/stream4-forward-plan.md`. Building a real queue now would bake in a
 * guess on both.
 *
 * When F4 lands: replace the body with a real enqueue (Cloud Tasks is the
 * likely fit — point-to-point, no topic/subscription infra needed for a
 * single producer/single consumer, and this repo has no existing Pub/Sub or
 * Cloud Tasks precedent either way).
 */

export interface EnrichmentQueueInput {
    /** The reply post's id (Antiphony's `POST /api/v1/posts` response). */
    postId: string;
    /** The parent (prompt or reply) this post answers, by `at://` uri. */
    parentUri: string;
    /** The reply's author (Antiphony's opaque `authorId`). */
    authorId: string;
}

export async function enqueueReplyEnrichment(input: EnrichmentQueueInput): Promise<void> {
    logger.info({ ...input }, '[enrichment-queue] would enqueue reply enrichment (F4 stub, no-op)');
}
