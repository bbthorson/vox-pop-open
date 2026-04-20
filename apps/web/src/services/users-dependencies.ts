import 'server-only';
import { getAdminDb, getAdminAuth } from '@/lib/firebase/admin';
import { firestore } from 'firebase-admin';
import { UserRecordSchema, ProfileViewSchema, ProfileViewBasicSchema } from 'shared/types';
import type { ProfileView } from 'shared/types';
import { ConflictError } from 'shared/errors';
import logger from '@/lib/logger';
import type {
    UpdateProfileDto,
    UserDependencies,
} from '@vox-pop/core/services/users-dependencies';

// Re-export so apps/web callers can import the interface from the same path.
export type {
    UpdateProfileDto,
    UserDependencies,
} from '@vox-pop/core/services/users-dependencies';

// --- Firestore-backed default implementation ---

/**
 * Firestore `db.getAll()` accepts at most 1000 document references per call.
 * Bulk fetches chunk against this limit rather than hoping callers don't
 * exceed it.
 */
const FIRESTORE_GETALL_LIMIT = 1000;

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

/**
 * Basic-shape fallback used by the batch `getProfilesByIds` path. Mirrors
 * `fallbackProfile` but explicitly omits PII and admin fields — used when
 * Basic-schema parsing fails on a legacy user doc so that a schema gap in a
 * single record cannot reopen the PII leak the batch path is there to close.
 */
function basicFallbackProfile(userData: FirebaseFirestore.DocumentData, id: string): ProfileView {
    return {
        id,
        handle: userData.handle,
        displayName: userData.displayName,
        avatarUrl: userData.avatarUrl,
        bio: userData.bio,
        stats: userData.stats || { followers: 0, following: 0, prompts: 0 },
        badges: userData.badges,
        isVerified: userData.isVerified,
        createdAt: userData.createdAt,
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
        const db = getAdminDb();

        // `getAll` caps at 1000 refs per call; chunk for safety.
        const snapshots: FirebaseFirestore.DocumentSnapshot[] = [];
        for (let i = 0; i < uniqueUids.length; i += FIRESTORE_GETALL_LIMIT) {
            const refs = uniqueUids.slice(i, i + FIRESTORE_GETALL_LIMIT).map(uid => usersCollection().doc(uid));
            const chunk = await db.getAll(...refs);
            snapshots.push(...chunk);
        }

        const profiles: ProfileView[] = [];
        for (const doc of snapshots) {
            if (!doc.exists) continue;
            const userData = doc.data();
            if (!userData) continue;

            // Hydration-layer narrowing: batch lookup is the default feeder
            // for `loadUser` (hydrating author/recipient across every
            // PromptView / ReplyView), so it MUST NOT admit PII or admin
            // fields. Explicit field selection + ProfileViewBasicSchema
            // ensures email/phoneNumber/lastSeenAt/unreadReplyCount/settings/
            // blockedUsers/followers/following/reportCount/isBanned never
            // cross the hydration boundary. Callers that legitimately need
            // more fields (self profile on /users/me, phone enrichment for
            // lite repliers in CRM) use dedicated paths.
            //
            // NOTE: batch lookup does not filter deactivated accounts —
            // matches existing behavior where deactivated users can still
            // appear in hydrated lists (e.g., historical reply authors).
            const result = ProfileViewBasicSchema.safeParse({
                id: doc.id,
                handle: userData.handle,
                displayName: userData.displayName,
                avatarUrl: userData.avatarUrl,
                bio: userData.bio,
                stats: userData.stats,
                badges: userData.badges,
                isVerified: userData.isVerified,
                createdAt: userData.createdAt,
            });
            if (result.success) {
                profiles.push(result.data as ProfileView);
            } else {
                logger.error(
                    `[users-deps] Schema validation failed for UID ${doc.id}:`,
                    JSON.stringify(result.error.format(), null, 2),
                );
                profiles.push(basicFallbackProfile(userData, doc.id));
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

    async updateUserProfile(uid, updates: UpdateProfileDto) {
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
