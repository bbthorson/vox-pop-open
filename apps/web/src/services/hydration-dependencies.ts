import 'server-only';
import { cache } from 'react';
import DataLoader from 'dataloader';
import { getAdminDb } from '@/lib/firebase/admin';
import { firebaseCoreServices } from './core-services-firebase';
import { PromptDocument } from 'shared/types/storage';
import { ProfileView } from 'shared/types';

/**
 * HydrationDependencies is the portable interface that the HydrationService
 * uses to access the underlying data store. The default implementation is
 * Firestore-backed; alternative implementations (Postgres, in-memory for
 * tests) can be plugged in during Phase 2 of the decoupling migration.
 *
 * This interface keeps the HydrationService body free of direct Firestore
 * calls. See `specs/decoupling-migration.md`.
 *
 * **Batching contract:** `loadUser` and `loadPrompt` are expected to batch
 * requests within a single render pass (N+1 prevention). The Firebase
 * implementation uses `DataLoader` wrapped in React's `cache()` for this;
 * alternative implementations must preserve equivalent per-request batching.
 */
export interface HydrationDependencies {
    /** Loads a single user profile by UID. Batched per render pass. */
    loadUser(id: string): Promise<ProfileView | null>;

    /** Loads a single prompt document (record + computed fields). Batched per render pass. */
    loadPrompt(id: string): Promise<PromptDocument | null>;

    /** Total member count for an organization. */
    countOrgMembers(orgId: string): Promise<number>;

    /** Role of a specific user in an org, or undefined if not a member. */
    getOrgMemberRole(orgId: string, userId: string): Promise<'owner' | 'admin' | 'member' | undefined>;

    /** Human-readable org name by ID, or null if missing. */
    getOrgName(orgId: string): Promise<string | null>;

    /**
     * Batch-fetch user profiles, with option to include private data. Separate
     * from `loadUser` because private-data fetches must not share a cache with
     * public-data fetches.
     */
    getUsersByIds(ids: string[], options?: { includePrivateData?: boolean }): Promise<ProfileView[]>;
}

// --- Firestore-backed default implementation ---

// DataLoaders are wrapped in `cache()` so each render pass gets its own
// loader instance, scoping the batch window to a single request.
//
// User batch fetches route through the CoreServices binding rather than
// calling `userService` directly — this keeps peer-service access flowing
// through the Phase 2.5 DI seam (see core-services.ts).
const getUserLoader = cache(() => new DataLoader<string, ProfileView | null>(async (ids) => {
    const users = await firebaseCoreServices.users.getUsersByIds([...ids]);
    const map = new Map(users.map(u => [u.id, u]));
    return ids.map(id => map.get(id) || null);
}));

const getPromptLoader = cache(() => new DataLoader<string, PromptDocument | null>(async (ids) => {
    const db = getAdminDb();
    const uniqueIds = [...new Set(ids)];
    const refs = uniqueIds.map(id => db.collection('prompts').doc(id));
    const snapshots = await db.getAll(...refs);

    const map = new Map<string, PromptDocument>();
    snapshots.forEach(snap => {
        if (snap.exists) {
            // Cast is safe: the loader is only called for collection 'prompts',
            // whose documents have computed fields (replyCount, lastReplyAt).
            map.set(snap.id, snap.data() as PromptDocument);
        }
    });

    return ids.map(id => map.get(id) || null);
}));

export const firebaseHydrationDependencies: HydrationDependencies = {
    loadUser: (id) => getUserLoader().load(id),
    loadPrompt: (id) => getPromptLoader().load(id),

    async countOrgMembers(orgId) {
        const snapshot = await getAdminDb().collection(`organizations/${orgId}/members`).count().get();
        return snapshot.data().count;
    },

    async getOrgMemberRole(orgId, userId) {
        const doc = await getAdminDb().collection(`organizations/${orgId}/members`).doc(userId).get();
        if (!doc.exists) return undefined;
        return doc.data()?.role as 'owner' | 'admin' | 'member' | undefined;
    },

    async getOrgName(orgId) {
        const doc = await getAdminDb().collection('organizations').doc(orgId).get();
        if (!doc.exists) return null;
        return (doc.data()?.name as string) || null;
    },

    getUsersByIds: (ids, options) => firebaseCoreServices.users.getUsersByIds(ids, options),
};
