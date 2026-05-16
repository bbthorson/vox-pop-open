import 'server-only';
import { getAdminDb } from '@/lib/firebase/admin';
import { firestore } from 'firebase-admin';
import { ReplyRecordSchema, ReplyEnrichmentRecordSchema } from 'shared/types';
import type { ReplyRecord, ReplyEnrichmentRecord } from 'shared/types';
import { NotFoundError } from 'shared/errors';
import logger from '@/lib/logger';
import type {
    ReplyDependencies,
    AggregateDeltaAccumulator,
} from '@vox-pop/core/services/replies-dependencies';
import {
    sentimentKey,
    promptAggregateUpdate,
    computeAggregateDelta,
} from '@vox-pop/core/services/replies-dependencies';

// Re-export so apps/web callers can import the interface from the same path.
export type {
    ReplyDependencies,
    ReplyQueryOptions,
    ReplyActivityRecord,
} from '@vox-pop/core/services/replies-dependencies';

const increment = (delta: number) => firestore.FieldValue.increment(delta);

// --- Firestore-backed default implementation ---

/**
 * Firestore write batches are capped at 500 operations per commit. Bulk
 * methods chunk against this limit rather than hoping callers don't exceed
 * it.
 */
const FIRESTORE_BATCH_LIMIT = 500;

/**
 * Firestore `db.getAll()` accepts at most 1000 document references per call.
 * Bulk fetches chunk against this limit. Same constant + pattern as
 * organizations-dependencies.ts, users-dependencies.ts, and
 * prompts-dependencies.ts.
 */
const FIRESTORE_GETALL_LIMIT = 1000;

function repliesCollection() {
    return getAdminDb().collection('replies');
}

function promptsCollection() {
    return getAdminDb().collection('prompts');
}

function activitiesCollection() {
    return getAdminDb().collection('activities');
}

/**
 * Applies the data-layer filters used by all reply reads:
 *   - deleted replies are always excluded
 *   - archived replies are excluded unless explicitly requested
 *   - legacy records that have no `status` but have `visibility !== 'public'`
 *     are excluded (pre-status-field visibility semantics)
 *
 * Filters operate on raw doc data (before schema parse) because the schema
 * defaults `status` to `'live'`, erasing the "no status" distinction after
 * parsing.
 */
function passesVisibilityFilter(
    data: FirebaseFirestore.DocumentData,
    includeArchived: boolean,
): boolean {
    if (data.status === 'deleted') return false;
    if (data.status === 'archived' && !includeArchived) return false;
    if (!data.status && data.visibility && data.visibility !== 'public') return false;
    return true;
}

function parseReplyDoc(doc: FirebaseFirestore.DocumentSnapshot | FirebaseFirestore.QueryDocumentSnapshot): ReplyRecord | null {
    const data = doc.data();
    if (!data) return null;
    const parsed = ReplyRecordSchema.safeParse({ id: doc.id, ...data });
    if (!parsed.success) {
        logger.error(
            `[replies-deps] Schema validation failed for reply ${doc.id}:`,
            JSON.stringify(parsed.error.format(), null, 2),
        );
        return null;
    }
    return parsed.data;
}

/**
 * Reply enrichments live in a sibling namespace from canonical records —
 * see specs/data-separation.md § 3. Path: `enrichments/replies/items/{id}`.
 * Mirrors `replyEnrichmentsCollection()` in the core-api binding.
 */
function replyEnrichmentsCollection() {
    return getAdminDb().collection('enrichments').doc('replies').collection('items');
}

function parseReplyEnrichmentDoc(doc: FirebaseFirestore.DocumentSnapshot): ReplyEnrichmentRecord | null {
    const data = doc.data();
    if (!data) return null;
    const parsed = ReplyEnrichmentRecordSchema.safeParse({ id: doc.id, ...data });
    if (!parsed.success) {
        logger.error('[replies-deps] schema validation failed for reply enrichment', {
            docId: doc.id,
            issues: parsed.error.format(),
        });
        return null;
    }
    return parsed.data;
}

export const firebaseReplyDependencies: ReplyDependencies = {
    async queryByPromptId(promptId, options) {
        const includeArchived = options?.includeArchived ?? false;
        const snapshot = await repliesCollection()
            .where('promptId', '==', promptId)
            .orderBy('createdAt', 'desc')
            .get();

        const results: ReplyRecord[] = [];
        for (const doc of snapshot.docs) {
            const data = doc.data();
            if (!passesVisibilityFilter(data, includeArchived)) continue;
            const record = parseReplyDoc(doc);
            if (record) results.push(record);
        }
        return results;
    },

    async queryByPromptIds(promptIds, options) {
        if (promptIds.length === 0) return [];
        const includeArchived = options?.includeArchived ?? false;

        // Firestore `in` is capped at 30 values; chunk the input.
        const chunks: string[][] = [];
        for (let i = 0; i < promptIds.length; i += 30) {
            chunks.push(promptIds.slice(i, i + 30));
        }

        const allRecords: ReplyRecord[] = [];
        await Promise.all(
            chunks.map(async chunk => {
                const snap = await repliesCollection().where('promptId', 'in', chunk).get();
                for (const doc of snap.docs) {
                    const data = doc.data();
                    if (!passesVisibilityFilter(data, includeArchived)) continue;
                    const record = parseReplyDoc(doc);
                    if (record) allRecords.push(record);
                }
            }),
        );
        return allRecords;
    },

    async getReplyById(replyId) {
        const doc = await repliesCollection().doc(replyId).get();
        if (!doc.exists) return null;
        return parseReplyDoc(doc);
    },

    async getRepliesByIds(replyIds) {
        if (replyIds.length === 0) return [];
        const db = getAdminDb();

        // `getAll` caps at 1000 refs per call; chunk for safety. Practically
        // unreachable in bulk ownership checks today (bounded by UI selection
        // sizes), but the binding is the right place to handle the cap.
        const snapshots: FirebaseFirestore.DocumentSnapshot[] = [];
        const collection = repliesCollection();
        for (let i = 0; i < replyIds.length; i += FIRESTORE_GETALL_LIMIT) {
            const refs = replyIds.slice(i, i + FIRESTORE_GETALL_LIMIT).map(id => collection.doc(id));
            const chunk = await db.getAll(...refs);
            snapshots.push(...chunk);
        }
        return snapshots.map(snap => (snap.exists ? parseReplyDoc(snap) : null));
    },

    newReplyId() {
        return repliesCollection().doc().id;
    },

    async updateReply(replyId, updates) {
        await repliesCollection().doc(replyId).update(updates);
    },

    async bulkUpdateReplies(replyIds, updates) {
        if (replyIds.length === 0) return;
        for (let i = 0; i < replyIds.length; i += FIRESTORE_BATCH_LIMIT) {
            const chunk = replyIds.slice(i, i + FIRESTORE_BATCH_LIMIT);
            const batch = getAdminDb().batch();
            for (const id of chunk) {
                batch.update(repliesCollection().doc(id), updates);
            }
            await batch.commit();
        }
    },

    async updateReplyStatusWithAggregates(prevReply, nextStatus) {
        const db = getAdminDb();
        await db.runTransaction(async t => {
            const replyRef = repliesCollection().doc(prevReply.id);
            const replyDoc = await t.get(replyRef);
            if (!replyDoc.exists) {
                throw new NotFoundError(`Reply ${prevReply.id} not found.`);
            }
            const currentReplyData = replyDoc.data() ?? {};
            const currentStatus = (currentReplyData.status as string | undefined) ?? 'live';

            t.update(replyRef, { status: nextStatus });

            const aggregateDelta = computeAggregateDelta(
                currentStatus,
                nextStatus,
                currentReplyData.aiStatus,
                currentReplyData.sentiment,
                currentReplyData.engagementScore,
                increment,
            );
            if (!aggregateDelta) return;

            const promptRef = promptsCollection().doc(prevReply.promptId);
            t.update(promptRef, aggregateDelta);
        });
    },

    async bulkUpdateRepliesStatusWithAggregates(prevReplies, nextStatus) {
        if (prevReplies.length === 0) return;

        const deltasByPrompt = new Map<string, AggregateDeltaAccumulator>();
        for (const prev of prevReplies) {
            const wasLive = prev.status === 'live';
            const isLive = nextStatus === 'live';
            if (wasLive === isLive) continue;
            if (prev.aiStatus !== 'complete') continue;
            if (typeof prev.engagementScore !== 'number') continue;
            const sk = sentimentKey(prev.sentiment);
            if (!sk) continue;

            const sign = isLive ? 1 : -1;
            const acc = deltasByPrompt.get(prev.promptId) ?? {
                sumDelta: 0,
                countDelta: 0,
                positive: 0,
                neutral: 0,
                negative: 0,
            };
            acc.sumDelta += sign * prev.engagementScore;
            acc.countDelta += sign;
            acc[sk] += sign;
            deltasByPrompt.set(prev.promptId, acc);
        }

        const db = getAdminDb();
        let writesInBatch = 0;
        let batch = db.batch();
        const commits: Promise<unknown>[] = [];
        const flush = () => {
            if (writesInBatch > 0) commits.push(batch.commit());
            batch = db.batch();
            writesInBatch = 0;
        };

        for (const prev of prevReplies) {
            batch.update(repliesCollection().doc(prev.id), { status: nextStatus });
            writesInBatch++;
            if (writesInBatch >= FIRESTORE_BATCH_LIMIT) flush();
        }
        for (const [promptId, d] of deltasByPrompt) {
            batch.update(promptsCollection().doc(promptId), promptAggregateUpdate(d, increment));
            writesInBatch++;
            if (writesInBatch >= FIRESTORE_BATCH_LIMIT) flush();
        }
        flush();
        await Promise.all(commits);
    },

    async markReplyRead(replyId, userId) {
        await repliesCollection().doc(replyId).update({
            readBy: firestore.FieldValue.arrayUnion(userId),
        });
    },

    async bulkMarkRepliesRead(replyIds, userId) {
        if (replyIds.length === 0) return;
        for (let i = 0; i < replyIds.length; i += FIRESTORE_BATCH_LIMIT) {
            const chunk = replyIds.slice(i, i + FIRESTORE_BATCH_LIMIT);
            const batch = getAdminDb().batch();
            for (const id of chunk) {
                batch.update(repliesCollection().doc(id), {
                    readBy: firestore.FieldValue.arrayUnion(userId),
                });
            }
            await batch.commit();
        }
    },

    newActivityId() {
        return activitiesCollection().doc().id;
    },

    async createReplyWithCounterIncrement(reply, activity) {
        const db = getAdminDb();
        await db.runTransaction(async t => {
            const promptRef = promptsCollection().doc(reply.promptId);
            const replyRef = repliesCollection().doc(reply.id);

            const promptDoc = await t.get(promptRef);
            if (!promptDoc.exists) {
                throw new NotFoundError(`Prompt ${reply.promptId} does not exist.`);
            }

            t.set(replyRef, reply);
            t.update(promptRef, {
                replyCount: firestore.FieldValue.increment(1),
                lastReplyAt: firestore.FieldValue.serverTimestamp(),
            });

            if (activity) {
                t.set(activitiesCollection().doc(activity.id), activity);
            }
        });
    },

    now() {
        return new Date();
    },

    // --- Reply Enrichments (sibling namespace: enrichments/replies/items/{id}) ---
    //
    // Per-reply CRM data owned by the prompt author. See specs/data-separation.md § 3.

    async getReplyEnrichmentById(replyId) {
        const doc = await replyEnrichmentsCollection().doc(replyId).get();
        if (!doc.exists) return null;
        return parseReplyEnrichmentDoc(doc);
    },

    async getReplyEnrichmentsByIds(replyIds) {
        const map = new Map<string, ReplyEnrichmentRecord>();
        if (replyIds.length === 0) return map;

        // Firestore getAll caps at 1000 refs per call.
        const refs = replyIds.map((id) => replyEnrichmentsCollection().doc(id));
        for (let i = 0; i < refs.length; i += FIRESTORE_GETALL_LIMIT) {
            const chunk = refs.slice(i, i + FIRESTORE_GETALL_LIMIT);
            const docs = await getAdminDb().getAll(...chunk);
            for (const doc of docs) {
                if (!doc.exists) continue;
                const parsed = parseReplyEnrichmentDoc(doc);
                if (parsed) map.set(doc.id, parsed);
            }
        }
        return map;
    },

    async updateReplyEnrichment(replyId, updates) {
        await replyEnrichmentsCollection().doc(replyId).set(updates, { merge: true });
    },
};
