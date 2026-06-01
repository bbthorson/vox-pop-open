/**
 * @proprietary Tier 2 — split-write helper for the AI-enrichment split
 * (`specs/ai-enrichment-split.md`).
 *
 * functions/ writers update reply state via this helper, which routes
 * each field to its single home:
 *   - AI-derived fields (transcription, sentiment, AI cluster, voice
 *     isolation, social-share video, plus the `notes` AI-summary
 *     default) → `enrichments/replies/items/{id}`.
 *   - Everything else (waveformPeaks, audioDurationSec, status flips,
 *     etc.) → canonical `replies/{id}`.
 *
 * Stage 4 of the migration retired the dual-write phase: canonical no
 * longer carries the lifted fields, so writing them there would just
 * pollute storage. Callers continue to pass a flat update map; the
 * splitter routes appropriately.
 *
 * `waveformPeaks` and `audioDurationSec` stay on canonical per spec § 5
 * (ffmpeg outputs, not paid-tier AI; self-hosters without paid AI still
 * need them on every reply for the audio player).
 */
import * as admin from "firebase-admin";
import { db } from "../admin";
import type { ReplyEnrichmentRecord } from "@vox-pop/shared";

/**
 * The set of `ReplyRecord` fields that live on the enrichment doc
 * (`enrichments/replies/items/{id}`) instead of canonical. The
 * split-write helpers route any update to one of these fields into
 * the enrichment doc; everything else stays canonical. Mirrors
 * `ReplyEnrichmentRecordSchema`'s fields from
 * `packages/shared/types/records.ts`.
 *
 * **`notes` belongs here even though the spec's § 1 table doesn't list
 * it.** Reasoning: `transcribeAndScore` writes `notes: aiResult.summary`
 * as a default initial value, and the hydrator only ever reads `notes`
 * from enrichment. Routing it here is what makes that default surface
 * in the UI. Manual user edits via `updateReplyNotes` already write
 * directly to the enrichment doc — those keep working unchanged.
 *
 * The `satisfies` guard below is a compile-time exhaustiveness check:
 * if `ReplyEnrichmentRecordSchema` adds or removes a field (excluding
 * `id`), TypeScript will error here, prompting a sync of this set.
 */
type _EnrichmentField = Exclude<keyof ReplyEnrichmentRecord, "id">;
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const _AI_ENRICHMENT_FIELDS_GUARD = {
    notes: true,
    aiStatus: true,
    aiError: true,
    aiSummary: true,
    aiLabels: true,
    transcription: true,
    sentiment: true,
    energyLevel: true,
    engagementScore: true,
    enhancedAudioUrl: true,
    enhancedStoragePath: true,
    socialVideoUrl: true,
    socialVideoStoragePath: true,
    socialVideoStatus: true,
    socialVideoError: true,
    socialVideoSourceAudio: true,
} satisfies Record<_EnrichmentField, true>;

const AI_ENRICHMENT_FIELDS = new Set<string>(Object.keys(_AI_ENRICHMENT_FIELDS_GUARD));

/**
 * Splits an update map by destination: AI-cluster fields go to the
 * enrichment doc, everything else stays on the canonical reply.
 * Returns `null` for either branch when that branch has nothing to
 * write — callers should skip the corresponding Firestore op.
 */
export function splitReplyUpdate(
    updates: Record<string, unknown>,
): {
    canonical: Record<string, unknown> | null;
    enrichment: Record<string, unknown> | null;
} {
    const canonical: Record<string, unknown> = {};
    const enrichment: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(updates)) {
        if (AI_ENRICHMENT_FIELDS.has(key)) {
            enrichment[key] = value;
        } else {
            canonical[key] = value;
        }
    }
    return {
        canonical: Object.keys(canonical).length > 0 ? canonical : null,
        enrichment: Object.keys(enrichment).length > 0 ? enrichment : null,
    };
}

/**
 * Reference to a reply's enrichment doc (`enrichments/replies/items/{id}`).
 * Exported so readers that need the AI fields at their new home (e.g. the
 * `transcribeAndScore` idempotency guard, Stage 4b-i) share one path
 * definition with the writers here.
 */
export function replyEnrichmentRef(replyId: string): admin.firestore.DocumentReference {
    return db
        .collection("enrichments")
        .doc("replies")
        .collection("items")
        .doc(replyId);
}

/**
 * Routes an update to its proper home — AI-cluster fields land on the
 * enrichment doc, everything else on the canonical reply doc. Use in
 * place of `db.collection("replies").doc(replyId).update(updates)` in
 * any writer that may touch AI-derived fields.
 *
 * Writes are issued in parallel via `Promise.all`. The enrichment write
 * uses `set` with `merge: true` (idempotent), so a partial failure
 * recovers on the next call.
 *
 * For transactional consistency with prompt-aggregate writes (the
 * `transcribeAndScore` aggregate path), use
 * `dualWriteReplyUpdateInTransaction` instead.
 */
export async function dualWriteReplyUpdate(
    replyId: string,
    updates: Record<string, unknown>,
): Promise<void> {
    const { canonical, enrichment } = splitReplyUpdate(updates);
    const writes: Promise<unknown>[] = [];
    if (canonical) {
        writes.push(db.collection("replies").doc(replyId).update(canonical));
    }
    if (enrichment) {
        writes.push(replyEnrichmentRef(replyId).set(enrichment, { merge: true }));
    }
    await Promise.all(writes);
}

/**
 * Transaction-aware variant. Queues the canonical and/or enrichment
 * writes on an in-flight transaction so they commit atomically with
 * any other transactional writes (e.g. the prompt-aggregate update in
 * `transcribeAndScore`).
 *
 * Callers must NOT await — Firestore transactions queue writes and
 * commit them at the end of the transaction callback.
 */
export function dualWriteReplyUpdateInTransaction(
    t: admin.firestore.Transaction,
    replyId: string,
    updates: Record<string, unknown>,
): void {
    const { canonical, enrichment } = splitReplyUpdate(updates);
    if (canonical) {
        t.update(db.collection("replies").doc(replyId), canonical);
    }
    if (enrichment) {
        t.set(replyEnrichmentRef(replyId), enrichment, { merge: true });
    }
}
