import 'server-only';
import { getAdminDb } from '@/lib/firebase/admin';
import { PromptDocument, PromptDocumentSchema } from 'shared/types/storage';
import { PromptRecord, PromptRecordSchema } from 'shared/types';
import logger from '@/lib/logger';

/**
 * PromptDependencies is the portable interface that the PromptService uses to
 * access the underlying data store. The default implementation is Firestore-
 * backed; alternative implementations (Postgres, in-memory for tests) can be
 * plugged in during Phase 2 of the decoupling migration.
 *
 * See `specs/decoupling-migration.md`. Pattern precedent:
 * `services/hydration-dependencies.ts`.
 */

export interface PromptQueryOptions {
    /**
     * Status filter:
     *  - `'live'` returns only live prompts (public-facing)
     *  - `'live-or-archived'` (default) excludes deleted prompts
     */
    status?: 'live' | 'live-or-archived';
    /** Page size. Default 20. */
    limit?: number;
    /** Cursor — prompt ID to start after (exclusive). */
    cursorPromptId?: string;
}

/**
 * Activity records are written alongside certain prompt operations (e.g. a
 * `Create` activity when a prompt is created). Kept narrow here because the
 * activity feature is still nascent; if/when Activities become their own
 * service, this type moves with them.
 */
export interface ActivityRecord {
    id: string;
    type: 'Create';
    actor: string;
    object: unknown;
    createdAt: Date;
}

export interface PromptDependencies {
    /** Query prompts by author, with cursor pagination. Invalid documents are skipped with a log. */
    queryByAuthor(authorId: string, options?: PromptQueryOptions): Promise<PromptDocument[]>;

    /** Query prompts in an organization context, with cursor pagination. */
    queryByOrg(orgId: string, options?: PromptQueryOptions): Promise<PromptDocument[]>;

    /** Fetch a single prompt document (record + computed fields) by ID, or null if missing. Throws on schema mismatch. */
    getDocumentById(promptId: string): Promise<PromptDocument | null>;

    /** Fetch a pure PromptRecord by ID (no computed fields), or null if missing. */
    getRecordById(promptId: string): Promise<PromptRecord | null>;

    /** Generate a new unique prompt ID without creating the document. */
    newPromptId(): string;

    /** Persist a prompt record (upsert). */
    savePrompt(record: PromptRecord & { replyCount: number }): Promise<void>;

    /** Apply a partial update to an existing prompt. Fails if the prompt doesn't exist. */
    updatePrompt(promptId: string, updates: Partial<PromptRecord>): Promise<void>;

    /** Generate a new unique activity ID. */
    newActivityId(): string;

    /** Persist an activity record. */
    saveActivity(activity: ActivityRecord): Promise<void>;

    /**
     * Current server time as a `Date`. Service code uses `Date` uniformly; the
     * implementation converts to whatever the storage layer requires
     * (Firestore accepts `Date` on writes and stores as `Timestamp`).
     */
    now(): Date;
}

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
