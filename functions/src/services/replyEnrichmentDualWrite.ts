/**
 * @proprietary Tier 2 — Stage 2 of the AI-enrichment split
 * (`specs/ai-enrichment-split.md`).
 *
 * functions/ writers dual-write AI-derived reply fields to BOTH the
 * canonical `replies/{id}` doc AND the new `enrichments/replies/items/{id}`
 * doc. This helper keeps the split consistent across writers
 * (`transcribeAndScore` and `generateSocialVideo` today; future writers
 * should adopt it too).
 *
 * Lifecycle:
 *
 * - **Stage 1** (already shipped): Schema scaffolding only. Hydrator
 *   applies enrichment-precedence over canonical for the lifted fields;
 *   enrichment doc is empty so canonical wins everywhere.
 * - **Stage 2** (this commit): Writers populate both. Hydrator's
 *   enrichment-precedence starts returning values from enrichment.
 *   Readers don't care because they still source `reply.record.X`
 *   (apps/web + apps/mobile haven't migrated yet).
 * - **Stage 3**: Reader migration — `reply.record.X` → `reply.X` (lifted
 *   form). Dual-write still active.
 * - **Stage 4**: Canonical-strip + one-shot migration. The `canonical`
 *   branch of this helper goes away then.
 *
 * `waveformPeaks` and `audioDurationSec` are intentionally NOT in the
 * enrichment field set — they stay on canonical per spec § 5 (ffmpeg
 * outputs, not paid-tier AI; self-hosters without paid AI still need
 * them on every reply for the audio player).
 */
import * as admin from "firebase-admin";
import { db } from "../admin";

/**
 * The set of `ReplyRecord` fields that move to the enrichment namespace
 * in Stage 4. During Stages 2–3 they're written to both canonical and
 * enrichment. Mirrors `ReplyEnrichmentRecordSchema`'s fields from
 * `packages/shared/types/records.ts`.
 *
 * Update this set if `ReplyEnrichmentRecordSchema` adds a new lifted
 * field — drift between the two breaks the dual-write equivalence
 * during Stages 2–3.
 *
 * **`notes` belongs here even though the spec's § 1 table doesn't list
 * it.** Reasoning: `transcribeAndScore` writes `notes: aiResult.summary`
 * to the canonical doc as a default, but canonical's `ReplyRecordSchema`
 * doesn't declare `notes`, so Zod strips it at parse time. Pre-Stage-2,
 * the default summary was effectively orphaned — the hydrator only ever
 * reads `notes` from enrichment, so users saw empty notes until they
 * manually edited. Dual-writing `notes` here recovers the intended
 * default-notes UX *and* prevents Stage 4 data loss when canonical
 * writes are stripped. (Manual user edits via `updateReplyNotes` already
 * write directly to the enrichment doc — those keep working unchanged.)
 */
const AI_ENRICHMENT_FIELDS = new Set<string>([
    // AI core (Gemini-generated)
    "aiStatus",
    "aiError",
    "aiSummary",
    "aiLabels",
    "transcription",
    "sentiment",
    "energyLevel",
    "engagementScore",
    "notes",
    // Voice isolation (paid tier)
    "enhancedAudioUrl",
    "enhancedStoragePath",
    // Social-share video (paid tier)
    "socialVideoUrl",
    "socialVideoStoragePath",
    "socialVideoStatus",
    "socialVideoError",
    "socialVideoSourceAudio",
]);

/**
 * Splits an update map by destination: which fields move to the
 * enrichment doc, which stay on the canonical reply. Exported for tests
 * and for the in-transaction variant.
 *
 * Note that during Stages 2–3 the `canonical` branch receives the FULL
 * update (including fields that the enrichment also gets) — dual-write,
 * not split-write. Stage 4 will narrow the canonical branch to drop the
 * enrichment-only fields.
 */
export function splitReplyUpdate(
    updates: Record<string, unknown>,
): {
    canonical: Record<string, unknown>;
    enrichment: Record<string, unknown> | null;
} {
    const enrichment: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(updates)) {
        if (AI_ENRICHMENT_FIELDS.has(key)) {
            enrichment[key] = value;
        }
    }
    return {
        canonical: updates,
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
 * Dual-writes an update to a reply's canonical doc AND the enrichment
 * doc. Use in place of `db.collection("replies").doc(replyId).update(updates)`
 * in any writer that touches AI-derived fields.
 *
 * Both writes are issued in parallel via `Promise.all`. If the canonical
 * write succeeds but the enrichment write fails (or vice versa), the
 * next dual-write call recovers drift because the enrichment write uses
 * `set` with `merge: true` (idempotent).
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
    const writes: Promise<unknown>[] = [
        db.collection("replies").doc(replyId).update(canonical),
    ];
    if (enrichment) {
        writes.push(replyEnrichmentRef(replyId).set(enrichment, { merge: true }));
    }
    await Promise.all(writes);
}

/**
 * Transaction-aware variant. Adds both writes to an in-flight
 * transaction so the canonical write, the enrichment write, and any
 * other transactional writes (e.g. the prompt-aggregate update in
 * `transcribeAndScore`) commit atomically.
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
    t.update(db.collection("replies").doc(replyId), canonical);
    if (enrichment) {
        t.set(replyEnrichmentRef(replyId), enrichment, { merge: true });
    }
}
