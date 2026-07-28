import admin from 'firebase-admin';
import { getAdminDb } from '../../../lib/firebase-admin.js';
import { PersonEnrichmentRecordSchema } from 'shared/types/records';
import type { PersonEnrichmentRecord } from 'shared/types/records';
import { personEnrichmentId } from '@vox-pop/hosted/services/person-enrichments';
import type {
    PersonEnrichmentsDependencies,
    PersonEnrichmentUpdate,
} from '@vox-pop/hosted/ports/person-enrichments-dependencies';
import { logger } from '../../../lib/logger.js';

/**
 * Firebase Admin binding for {@link PersonEnrichmentsDependencies}.
 *
 * Enrichments live in the sibling namespace from canonical records (see
 * `specs/data-separation.md` § 3), mirroring the reply-enrichment layout.
 * Path: `enrichments/people/items/{viewerUid}_{targetUid}` — the intermediate
 * `people` segment is a document id under `enrichments`, with the items nested
 * beneath it.
 *
 * Moved here verbatim from the standalone `apps/relationships` deployable,
 * which this BFF absorbed — the storage layout is unchanged, so existing
 * documents are read and written exactly as before.
 */
function personEnrichmentsCollection() {
    return getAdminDb().collection('enrichments').doc('people').collection('items');
}

function parsePersonEnrichmentDoc(
    doc: FirebaseFirestore.DocumentSnapshot,
): PersonEnrichmentRecord | null {
    const data = doc.data();
    if (!data) return null;
    const parsed = PersonEnrichmentRecordSchema.safeParse({ id: doc.id, ...data });
    if (!parsed.success) {
        logger.error(
            { docId: doc.id, issues: parsed.error.format() },
            '[person-enrichments] schema validation failed',
        );
        return null;
    }
    return parsed.data;
}

// Firestore prefix-match sentinel: the highest code point that sorts after any
// realistic key suffix. Built via fromCodePoint so no literal high char sits in
// the source (which trips up some editors/tools).
const HIGH_SENTINEL = String.fromCodePoint(0xf8ff);

export const firebasePersonEnrichmentsDependencies: PersonEnrichmentsDependencies = {
    async getEnrichment(viewerUid: string, targetUid: string) {
        const doc = await personEnrichmentsCollection().doc(personEnrichmentId(viewerUid, targetUid)).get();
        if (!doc.exists) return null;
        return parsePersonEnrichmentDoc(doc);
    },

    async setEnrichment(viewerUid: string, targetUid: string, update: PersonEnrichmentUpdate) {
        // Merge-write so a partial update (just notes, just tags) doesn't blow
        // away the other field. `set(..., merge: true)` upserts on first write.
        const payload: Record<string, unknown> = {
            lastUpdated: admin.firestore.FieldValue.serverTimestamp(),
        };
        if (update.notes !== undefined) payload.notes = update.notes;
        if (update.tags !== undefined) payload.tags = update.tags;
        // '' is a meaningful value here (the viewer cleared their label), so
        // the guard is on `undefined`, not on falsiness.
        if (update.displayName !== undefined) payload.displayName = update.displayName;
        await personEnrichmentsCollection()
            .doc(personEnrichmentId(viewerUid, targetUid))
            .set(payload, { merge: true });
    },

    async appendAlias(viewerUid: string, primaryUid: string, alias: string) {
        // arrayUnion dedups; merge-write upserts the doc if the viewer has no
        // prior enrichment for this primary.
        await personEnrichmentsCollection()
            .doc(personEnrichmentId(viewerUid, primaryUid))
            .set(
                {
                    aliases: admin.firestore.FieldValue.arrayUnion(alias),
                    lastUpdated: admin.firestore.FieldValue.serverTimestamp(),
                },
                { merge: true },
            );
    },

    async listViewerEnrichments(viewerUid: string) {
        // All docs whose composite id is prefixed by `${viewerUid}_`. Range
        // query on documentId() — `[prefix, prefix + HIGH_SENTINEL)` — is the
        // standard Firestore prefix-match. No `viewerUid` field needed (the
        // schema is id-only by design; see specs/people-enrichment-split.md).
        const prefix = `${viewerUid}_`;
        const snap = await personEnrichmentsCollection()
            .where(admin.firestore.FieldPath.documentId(), '>=', prefix)
            .where(admin.firestore.FieldPath.documentId(), '<', prefix + HIGH_SENTINEL)
            .get();
        return snap.docs
            .map((d) => parsePersonEnrichmentDoc(d))
            .filter((r): r is PersonEnrichmentRecord => r !== null);
    },
};
