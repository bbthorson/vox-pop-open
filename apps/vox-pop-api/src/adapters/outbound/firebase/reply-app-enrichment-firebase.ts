import { FieldValue } from 'firebase-admin/firestore';
import { getAdminDb } from '../../../lib/firebase-admin.js';
import { logger } from '../../../lib/logger.js';
import { ReplyAppEnrichmentRecordSchema, type ReplyAppEnrichmentRecord } from 'shared/types/records';
import type {
    ReplyAppEnrichmentDependencies,
    ReplyAppEnrichmentUpdate,
} from '@vox-pop/hosted/ports/reply-app-enrichment-dependencies';

/**
 * Firebase-wired `ReplyAppEnrichmentDependencies` binding for the Vox Pop BFF
 * (Stream 4 F4, "app-enrichment home"). The storage-agnostic
 * `ReplyAppEnrichmentService` (`@vox-pop/hosted`) delegates here.
 *
 * Storage path: `enrichments/replies/items/{postId}` — the tier-2 enrichment
 * namespace, keyed by Antiphony **post id** (not the legacy Firestore
 * `replyId`). One doc per reply; the reply has exactly one recipient (the
 * thread-root author), so notes/read-state/sentiment are single-valued, not
 * per-viewer keyed.
 *
 * Batched-read posture mirrors `prompt-app-state.ts`'s `getPromptAppStates`
 * (one `getAll` round trip regardless of page size) so a thread/feed view never
 * hydrates enrichment in a loop. Reads are schema-validated at the boundary
 * (like `connector-config-dependencies.ts`): a drifted/partial doc reads as
 * absent rather than throwing, with the failure logged.
 */

function enrichmentsCollection() {
    return getAdminDb().collection('enrichments').doc('replies').collection('items');
}

/** Validate a stored doc into a record, injecting `id` from the doc id (not
 *  stored in the doc body). Returns null on drift/corruption, logging it. */
function parseDoc(doc: FirebaseFirestore.DocumentSnapshot): ReplyAppEnrichmentRecord | null {
    if (!doc.exists) return null;
    const parsed = ReplyAppEnrichmentRecordSchema.safeParse({ ...doc.data(), id: doc.id });
    if (!parsed.success) {
        logger.error(
            { err: parsed.error, postId: doc.id },
            '[bff/reply-app-enrichment] doc failed schema validation (drift) — treating as absent',
        );
        return null;
    }
    return parsed.data;
}

/**
 * Translate the port's `null`-means-clear convention into Firestore's
 * `FieldValue.delete()` sentinel (same idiom as `voicemail-routing.ts`).
 *
 * A merge-write of a literal `null` would *store* null, which reads back
 * correctly — the record schema declares the clearable fields nullable — but
 * leaves the doc accumulating dead keys, and makes `readAt` present-but-null,
 * which any future `orderBy('readAt')` query would then match. Deleting the key
 * makes "never read" and "marked unread again" the same state, which is what
 * the composed view already assumes.
 */
function toFirestoreUpdate(update: ReplyAppEnrichmentUpdate): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(update)) {
        out[key] = value === null ? FieldValue.delete() : value;
    }
    return out;
}

export const firebaseReplyAppEnrichmentDependencies: ReplyAppEnrichmentDependencies = {
    async getEnrichment(postId: string): Promise<ReplyAppEnrichmentRecord | null> {
        if (!postId || !postId.trim()) return null;
        const snap = await enrichmentsCollection().doc(postId).get();
        return parseDoc(snap);
    },

    async getEnrichments(postIds: string[]): Promise<Map<string, ReplyAppEnrichmentRecord>> {
        const result = new Map<string, ReplyAppEnrichmentRecord>();
        if (postIds.length === 0) return result;

        // Dedupe before building refs — a page with a repeated id would
        // otherwise fetch the same doc twice in one `getAll` round trip.
        const uniqueIds = Array.from(new Set(postIds.filter((id) => id && id.trim())));
        if (uniqueIds.length === 0) return result;

        const col = enrichmentsCollection();
        const docs = await getAdminDb().getAll(...uniqueIds.map((id) => col.doc(id)));
        for (const doc of docs) {
            const record = parseDoc(doc);
            if (record) result.set(doc.id, record);
        }
        return result;
    },

    async setEnrichment(postId: string, update: ReplyAppEnrichmentUpdate): Promise<void> {
        // Guard an empty/whitespace id like the read paths — `doc('')` throws in
        // the Firestore Admin SDK, so bail before touching the collection.
        if (!postId || !postId.trim()) return;
        // Merge-write so the first writer creates the doc and later app actions
        // (notes / status / read) each touch only their own fields. `id` is the
        // doc id, never part of the body.
        if (Object.keys(update).length === 0) return;
        await enrichmentsCollection().doc(postId).set(toFirestoreUpdate(update), { merge: true });
    },

    async listByAiStatus(
        aiStatus: NonNullable<ReplyAppEnrichmentRecord['aiStatus']>,
        limit: number,
    ): Promise<ReplyAppEnrichmentRecord[]> {
        if (limit <= 0) return [];

        // `orderBy('aiAttemptedAt')` is what makes the sweep fair rather than
        // starving (see the port). Note the Firestore consequence: ordering by a
        // field EXCLUDES documents that don't have it. Records written before
        // `aiAttemptedAt` existed would be invisible to the sweep forever — so
        // `enqueueReplyEnrichment` seeds it at creation, and every attempt
        // rewrites it. Backfilling pre-existing docs is part of the #8 backfill.
        //
        // Requires the composite index (aiStatus ASC, aiAttemptedAt ASC) in
        // firestore.indexes.json — Firestore's automatic single-field indexes
        // don't cover equality + orderBy on a different field.
        const snap = await enrichmentsCollection()
            .where('aiStatus', '==', aiStatus)
            .orderBy('aiAttemptedAt', 'asc')
            .limit(limit)
            .get();

        // A drifted doc reads as absent (same posture as the point reads) rather
        // than failing the whole sweep — one bad record must not stop the queue.
        return snap.docs.map(parseDoc).filter((r): r is ReplyAppEnrichmentRecord => r !== null);
    },
};
