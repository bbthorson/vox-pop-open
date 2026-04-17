import 'server-only';
import { getAdminDb } from '@/lib/firebase/admin';
import { firestore } from 'firebase-admin';
import { ReplyRecord, ReplyRecordSchema } from 'shared/types';
import { NotFoundError } from 'shared/errors';
import logger from '@/lib/logger';

/**
 * ReplyDependencies is the portable interface that ReplyService uses to access
 * the underlying data store. The default implementation is Firestore-backed;
 * alternative implementations (Postgres, in-memory for tests) can be plugged in
 * during Phase 2 of the decoupling migration.
 *
 * See `specs/decoupling-migration.md`. Pattern precedent:
 * `services/prompts-dependencies.ts`.
 *
 * Transactions: rather than exposing a generic `runTransaction(fn)` that would
 * leak Firestore-specific semantics into the service, the one atomic operation
 * we need is bundled into a single named method
 * (`createReplyWithCounterIncrement`) whose implementation chooses the right
 * primitives for its store.
 */

export interface ReplyQueryOptions {
    /** When true, include replies with `status === 'archived'`. Default: false. */
    includeArchived?: boolean;
    // Deleted replies and legacy records with non-public `visibility` are
    // always excluded at the data layer.
}

/**
 * Activity records are written alongside reply creation. Mirrors
 * `ActivityRecord` in prompts-dependencies; kept inline here so the reply
 * deps don't import from the prompt deps during the migration.
 */
export interface ReplyActivityRecord {
    id: string;
    type: 'Reply';
    actor: string;
    object: unknown;
    createdAt: Date;
}

export interface ReplyDependencies {
    // --- Queries ---

    /** Fetch all replies for a prompt, ordered by createdAt desc. Applies status/legacy filters. */
    queryByPromptId(promptId: string, options?: ReplyQueryOptions): Promise<ReplyRecord[]>;

    /**
     * Fetch replies across many prompts. Implementation handles batching
     * (Firestore `in` queries are capped at 30 values; Postgres has no such
     * cap). Result ordering is not specified — the caller groups and sorts.
     */
    queryByPromptIds(promptIds: string[], options?: ReplyQueryOptions): Promise<ReplyRecord[]>;

    /** Fetch a single reply record by ID, or null if missing. */
    getReplyById(replyId: string): Promise<ReplyRecord | null>;

    /**
     * Batch fetch reply records by ID. Result is positionally aligned with
     * the input — `null` at indices where the reply is missing or fails
     * schema validation. Callers that need only the found subset should
     * filter out nulls.
     */
    getRepliesByIds(replyIds: string[]): Promise<Array<ReplyRecord | null>>;

    // --- Writes ---

    /** Generate a new unique reply ID without creating the document. */
    newReplyId(): string;

    /** Apply a partial update to a single reply. */
    updateReply(replyId: string, updates: Partial<ReplyRecord>): Promise<void>;

    /** Apply the same partial update to many replies atomically where possible. */
    bulkUpdateReplies(replyIds: string[], updates: Partial<ReplyRecord>): Promise<void>;

    /** Add `userId` to the reply's `readBy` set (idempotent). Hides arrayUnion. */
    markReplyRead(replyId: string, userId: string): Promise<void>;

    /** Add `userId` to many replies' `readBy` sets atomically where possible. */
    bulkMarkRepliesRead(replyIds: string[], userId: string): Promise<void>;

    // --- Named transaction ---

    /** Generate a new unique activity ID. */
    newActivityId(): string;

    /**
     * Atomically: verifies the parent prompt exists (throws NotFoundError),
     * writes the reply, increments `prompt.replyCount`, updates
     * `prompt.lastReplyAt`, and — if `activity` is provided — writes the
     * activity record.
     *
     * This is the one operation where atomicity is a correctness requirement:
     * a reply that lands without its counter increment is a silent data bug.
     */
    createReplyWithCounterIncrement(
        reply: ReplyRecord,
        activity: ReplyActivityRecord | null,
    ): Promise<void>;

    /** Current server time as a `Date`. */
    now(): Date;
}

// --- Firestore-backed default implementation ---

/**
 * Firestore write batches are capped at 500 operations per commit. Bulk
 * methods chunk against this limit rather than hoping callers don't exceed
 * it.
 */
const FIRESTORE_BATCH_LIMIT = 500;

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
                // No orderBy — avoids needing a composite index for `in + createdAt`.
                // Service sorts in memory after grouping.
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
        // `getAll` returns docs in input order. Single RPC instead of N.
        const refs = replyIds.map(id => repliesCollection().doc(id));
        const snapshots = await getAdminDb().getAll(...refs);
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
        // Firestore batches cap at 500 ops; chunk to stay safe for large
        // bulk actions. Serial commits (not parallel) so failures surface
        // with clear ordering.
        for (let i = 0; i < replyIds.length; i += FIRESTORE_BATCH_LIMIT) {
            const chunk = replyIds.slice(i, i + FIRESTORE_BATCH_LIMIT);
            const batch = getAdminDb().batch();
            for (const id of chunk) {
                batch.update(repliesCollection().doc(id), updates);
            }
            await batch.commit();
        }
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
};
