import 'server-only';
import { getAdminDb } from '@/lib/firebase/admin';
import { PromptDocument, PromptDocumentSchema } from 'shared/types/storage';
import { PromptRecordSchema } from 'shared/types';
import logger from '@/lib/logger';
import type { PromptDependencies, PromptQueryOptions } from '@vox-pop/core/services/prompts-dependencies';

// Re-export interface types so apps/web callers can continue importing from this path.
export type {
    PromptDependencies,
    PromptQueryOptions,
    ActivityRecord,
} from '@vox-pop/core/services/prompts-dependencies';

// --- Firestore-backed default implementation ---

async function applyListQuery(
    base: FirebaseFirestore.Query,
    options: PromptQueryOptions | undefined,
    collectionRef: FirebaseFirestore.CollectionReference,
): Promise<FirebaseFirestore.Query> {
    const { status = 'live-or-archived', limit = 20, cursorPromptId } = options ?? {};

    let q = status === 'live'
        ? base.where('status', '==', 'live')
        : base.where('status', 'in', ['live', 'archived']);

    q = q.orderBy('createdAt', 'desc').limit(limit);

    if (cursorPromptId) {
        const lastDocSnap = await collectionRef.doc(cursorPromptId).get();
        if (lastDocSnap.exists) {
            q = q.startAfter(lastDocSnap);
        }
    }

    return q;
}

function parseQueryResults(snapshot: FirebaseFirestore.QuerySnapshot): PromptDocument[] {
    const results: PromptDocument[] = [];
    for (const doc of snapshot.docs) {
        const parsed = PromptDocumentSchema.safeParse({ id: doc.id, ...doc.data() });
        if (!parsed.success) {
            logger.error(
                `[prompts-deps] Schema validation failed for prompt ${doc.id}:`,
                JSON.stringify(parsed.error.format(), null, 2),
            );
            continue;
        }
        results.push(parsed.data);
    }
    return results;
}

export const firebasePromptDependencies: PromptDependencies = {
    async queryByAuthor(authorId, options) {
        const promptsRef = getAdminDb().collection('prompts');
        const q = await applyListQuery(promptsRef.where('authorId', '==', authorId), options, promptsRef);
        const snapshot = await q.get();
        return parseQueryResults(snapshot);
    },

    async queryByOrg(orgId, options) {
        const promptsRef = getAdminDb().collection('prompts');
        const q = await applyListQuery(promptsRef.where('orgId', '==', orgId), options, promptsRef);
        const snapshot = await q.get();
        return parseQueryResults(snapshot);
    },

    async getDocumentById(promptId) {
        const docSnap = await getAdminDb().collection('prompts').doc(promptId).get();
        if (!docSnap.exists) return null;
        const data = docSnap.data();
        if (!data) return null;
        return PromptDocumentSchema.parse({ id: docSnap.id, ...data });
    },

    async getRecordById(promptId) {
        const docSnap = await getAdminDb().collection('prompts').doc(promptId).get();
        if (!docSnap.exists) return null;
        const data = docSnap.data();
        if (!data) return null;
        return PromptRecordSchema.parse({ id: docSnap.id, ...data });
    },

    async getRecordsByIds(promptIds) {
        if (promptIds.length === 0) return [];
        const db = getAdminDb();
        // `getAll` returns docs in input order — single RPC instead of N.
        const refs = promptIds.map(id => db.collection('prompts').doc(id));
        const snapshots = await db.getAll(...refs);
        return snapshots.map(snap => {
            if (!snap.exists) return null;
            const data = snap.data();
            if (!data) return null;
            const parsed = PromptRecordSchema.safeParse({ id: snap.id, ...data });
            if (!parsed.success) {
                logger.error(
                    `[prompts-deps] Schema validation failed for prompt ${snap.id}:`,
                    JSON.stringify(parsed.error.format(), null, 2),
                );
                return null;
            }
            return parsed.data;
        });
    },

    newPromptId() {
        return getAdminDb().collection('prompts').doc().id;
    },

    async savePrompt(record) {
        await getAdminDb().collection('prompts').doc(record.id).set(record);
    },

    async updatePrompt(promptId, updates) {
        await getAdminDb().collection('prompts').doc(promptId).update(updates);
    },

    newActivityId() {
        return getAdminDb().collection('activities').doc().id;
    },

    async saveActivity(activity) {
        await getAdminDb().collection('activities').doc(activity.id).set(activity);
    },

    now() {
        // Firestore accepts Date on writes and stores as Timestamp; core code
        // uses Date uniformly so the service is portable.
        return new Date();
    },
};
