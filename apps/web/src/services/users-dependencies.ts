import 'server-only';
import { getAdminDb, getAdminAuth } from '@/lib/firebase/admin';
import { firestore } from 'firebase-admin';
import { UserRecordSchema, ProfileViewSchema } from 'shared/types';
import type { UserRecord, ProfileView } from 'shared/types';
import { ConflictError } from 'shared/errors';
import logger from '@/lib/logger';

/**
 * UserDependencies is the portable interface that UserService uses to access
 * the underlying data store and identity provider. The default implementation
 * is Firestore + Firebase Auth backed; alternative implementations (Postgres,
 * generic OIDC, in-memory for tests) can be plugged in during Phase 2 of the
 * decoupling migration.
 *
 * See `specs/decoupling-migration.md`. Pattern precedent:
 * `services/prompts-dependencies.ts` and `services/replies-dependencies.ts`.
 *
 * Per the migration spec's Task C design notes:
 *  - Firebase Auth access is a single narrow method (`getPhoneNumbersForUids`).
 *  - The handle-swap transaction is collapsed into the high-level
 *    `updateUserProfile` method rather than exposing a generic `runTransaction`.
 */

export interface UpdateProfileDto {
    handle?: string;
    bio?: string;
    avatarUrl?: string | null;
    updatedAt?: Date;
    id?: string;
    createdAt?: Date;
}

export interface UserDependencies {
    // --- Reads ---

    /** Resolve a handle to a uid via the `handles` collection (source of truth). */
    resolveHandle(handle: string): Promise<string | null>;

    /** Legacy fallback: find a user by the `handle` field on the `users` collection. Skips deactivated. */
    findProfileByHandleField(handle: string): Promise<ProfileView | null>;

    /** Legacy fallback: find a user by the `username` field on the `users` collection. Skips deactivated. */
    findProfileByUsernameField(username: string): Promise<ProfileView | null>;

    /** Fetch a ProfileView by UID, merging in RSS enrichment. Skips deactivated. */
    getProfileByUid(uid: string): Promise<ProfileView | null>;

    /**
     * Batch fetch ProfileViews by UIDs. Deduplicates inputs. Does NOT skip
     * deactivated accounts — callers that need that filter should apply it
     * themselves (matches existing behavior).
     */
    getProfilesByIds(uids: string[]): Promise<ProfileView[]>;

    /** Fetch a schema-validated UserRecord by UID. */
    getUserRecordByUid(uid: string): Promise<UserRecord | null>;

    /** Return every handle string (doc IDs of the `handles` collection). */
    listAllHandles(): Promise<string[]>;

    // --- Identity provider ---

    /**
     * Look up phone numbers for a set of uids via the identity provider.
     * Missing phones (or auth lookup failures) produce absent keys rather
     * than throwing — callers treat phone data as best-effort enrichment.
     */
    getPhoneNumbersForUids(uids: string[]): Promise<Map<string, string>>;

    // --- Writes ---

    /**
     * Create a stub user document if it doesn't already exist.
     * Returns true if the stub was created; false if a user already existed.
     * Callers use the return value to decide whether to run first-time
     * side-effects (e.g., creating the General Inbox prompt).
     */
    ensureUserStub(uid: string): Promise<boolean>;

    /**
     * Atomically update a user profile. If `updates.handle` is set and
     * different from the current handle, performs a handle swap:
     *   - claims `handles/{newHandle}` for the user (throws ConflictError
     *     if already owned by a different uid)
     *   - releases `handles/{oldHandle}` if one existed
     *   - applies the profile updates with merge
     *
     * This is the one operation where atomicity is a correctness requirement:
     * a partially-applied handle swap produces duplicate handle claims.
     */
    updateUserProfile(uid: string, updates: UpdateProfileDto): Promise<void>;

    now(): Date;
}

// --- Firestore-backed default implementation ---

function usersCollection() {
    return getAdminDb().collection('users');
}

function handlesCollection() {
    return getAdminDb().collection('handles');
}

/**
 * Best-effort profile construction used when `ProfileViewSchema.safeParse`
 * fails on the stored data. Legacy records predate the schema, so we
 * construct a minimal ProfileView rather than returning null — matching
 * existing caller expectations.
 */
function fallbackProfile(userData: FirebaseFirestore.DocumentData, id: string, extras?: Partial<ProfileView>): ProfileView {
    return {
        ...userData,
        id,
        stats: userData.stats || { followers: 0, following: 0, prompts: 0 },
        ...(extras ?? {}),
    } as unknown as ProfileView;
}

async function parseProfileFromDoc(
    doc: FirebaseFirestore.DocumentSnapshot,
    extras?: { rssSummary?: unknown; inputHandle?: string },
): Promise<ProfileView | null> {
    if (!doc.exists) return null;
    const userData = doc.data();
    if (!userData) return null;
    if (userData.status === 'deactivated') return null;

    const combined = {
        ...userData,
        id: doc.id,
        ...(extras?.rssSummary !== undefined ? { rssSummary: extras.rssSummary } : {}),
    };

    const result = ProfileViewSchema.safeParse(combined);
    if (result.success) return result.data;

    logger.error(
        `[users-deps] Schema validation failed for profile ${doc.id}:`,
        JSON.stringify(result.error.format(), null, 2),
    );

    const fallbackExtras: Partial<ProfileView> = {};
    if (extras?.rssSummary !== undefined) {
        (fallbackExtras as { rssSummary?: unknown }).rssSummary = extras.rssSummary;
    }
    if (extras?.inputHandle) {
        (fallbackExtras as { handle?: string }).handle = (userData.handle as string | undefined) || extras.inputHandle;
        (fallbackExtras as { unreadReplyCount?: number }).unreadReplyCount = userData.unreadReplyCount || 0;
        (fallbackExtras as { newReplierCount?: number }).newReplierCount = userData.newReplierCount || 0;
    }
    return fallbackProfile(userData, doc.id, fallbackExtras);
}

export const firebaseUserDependencies: UserDependencies = {
    async resolveHandle(handle) {
        const snap = await handlesCollection().doc(handle).get();
        if (!snap.exists) return null;
        const data = snap.data();
        return data?.uid ?? null;
    },

    async findProfileByHandleField(handle) {
        const snap = await usersCollection().where('handle', '==', handle).limit(1).get();
        if (snap.empty) return null;
        return parseProfileFromDoc(snap.docs[0], { inputHandle: handle });
    },

    async findProfileByUsernameField(username) {
        const snap = await usersCollection().where('username', '==', username).limit(1).get();
        if (snap.empty) return null;
        return parseProfileFromDoc(snap.docs[0], { inputHandle: username });
    },

    async getProfileByUid(uid) {
        const userRef = usersCollection().doc(uid);
        const rssRef = userRef.collection('enrichment').doc('rss');

        const [docSnap, rssSnap] = await Promise.all([userRef.get(), rssRef.get()]);

        const rssSummary = rssSnap.exists ? rssSnap.data() : undefined;
        return parseProfileFromDoc(docSnap, { rssSummary });
    },

    async getProfilesByIds(uids) {
        if (uids.length === 0) return [];
        const uniqueUids = Array.from(new Set(uids));
        const refs = uniqueUids.map(uid => usersCollection().doc(uid));
        const snapshots = await getAdminDb().getAll(...refs);

        const profiles: ProfileView[] = [];
        for (const doc of snapshots) {
            if (!doc.exists) continue;
            const userData = doc.data();
            if (!userData) continue;

            // NOTE: batch lookup does not filter deactivated accounts — matches
            // existing behavior where deactivated users can still appear in
            // hydrated lists (e.g., historical reply authors).
            const result = ProfileViewSchema.safeParse({ ...userData, id: doc.id });
            if (result.success) {
                profiles.push(result.data);
            } else {
                logger.error(
                    `[users-deps] Schema validation failed for UID ${doc.id}:`,
                    JSON.stringify(result.error.format(), null, 2),
                );
                profiles.push(fallbackProfile(userData, doc.id));
            }
        }
        return profiles;
    },

    async getUserRecordByUid(uid) {
        const docSnap = await usersCollection().doc(uid).get();
        if (!docSnap.exists) return null;
        const userData = docSnap.data();
        if (!userData) return null;
        return UserRecordSchema.parse({ id: docSnap.id, ...userData });
    },

    async listAllHandles() {
        const snap = await handlesCollection().get();
        return snap.docs.map(doc => doc.id);
    },

    async getPhoneNumbersForUids(uids) {
        const phoneMap = new Map<string, string>();
        if (uids.length === 0) return phoneMap;

        try {
            const auth = getAdminAuth();
            // Firebase Admin getUsers accepts up to 100 identifiers per call.
            for (let i = 0; i < uids.length; i += 100) {
                const chunk = uids.slice(i, i + 100);
                const result = await auth.getUsers(chunk.map(uid => ({ uid })));
                for (const userRecord of result.users) {
                    if (userRecord.phoneNumber) {
                        phoneMap.set(userRecord.uid, userRecord.phoneNumber);
                    }
                }
            }
        } catch (error) {
            // Phone enrichment is best-effort; failures degrade gracefully.
            logger.error('[users-deps] Error fetching phone numbers from Auth:', error);
        }
        return phoneMap;
    },

    async ensureUserStub(uid) {
        const userRef = usersCollection().doc(uid);
        const docSnap = await userRef.get();
        if (docSnap.exists) return false;

        await userRef.set({
            id: uid,
            handle: '',
            createdAt: firestore.Timestamp.now(),
            stats: { followers: 0, following: 0, prompts: 0 },
        });
        return true;
    },

    async updateUserProfile(uid, updates) {
        const db = getAdminDb();
        await db.runTransaction(async t => {
            const userRef = usersCollection().doc(uid);
            const userDoc = await t.get(userRef);
            const currentData = userDoc.data() || {};

            // Handle swap — atomic check + claim + release.
            if (updates.handle && updates.handle !== currentData.handle) {
                const newHandleRef = handlesCollection().doc(updates.handle);
                const newHandleDoc = await t.get(newHandleRef);

                if (newHandleDoc.exists && newHandleDoc.data()?.uid !== uid) {
                    throw new ConflictError('Handle is already taken');
                }

                t.set(newHandleRef, { uid });

                if (currentData.handle) {
                    const oldHandleRef = handlesCollection().doc(currentData.handle);
                    t.delete(oldHandleRef);
                }
            }

            const finalUpdates: UpdateProfileDto = { ...updates, updatedAt: new Date() };

            // First-time initialization — set id/createdAt for new users.
            if (!currentData.createdAt) {
                finalUpdates.id = uid;
                finalUpdates.createdAt = new Date();
            }

            t.set(userRef, finalUpdates, { merge: true });
        });
    },

    now() {
        return new Date();
    },
};
