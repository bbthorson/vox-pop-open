import 'server-only';
import { cache } from 'react';
import DataLoader from 'dataloader';
import { getAdminDb } from '@/lib/firebase/admin';
import { firebaseCoreServices } from './core-services-firebase';
import type { PromptDocument } from 'shared/types/storage';
import type { ProfileView } from 'shared/types';
import type { HydrationDependencies } from '@vox-pop/core/services/hydration-dependencies';

// Re-export the interface so apps/web consumers can continue to import it
// from `@/services/hydration-dependencies` if needed.
export type { HydrationDependencies };

/**
 * Firestore-backed implementation of `HydrationDependencies`. Lives in
 * apps/web because it imports `firebase-admin` (via getAdminDb) and the
 * Firebase-wired `CoreServices` binding. The interface itself lives in
 * `packages/core/services/hydration-dependencies.ts`.
 *
 * **DataLoader caching:** the per-render loaders are wrapped in React's
 * `cache()` so each render pass gets its own loader instance, scoping
 * the batch window to a single request.
 *
 * User batch fetches route through `firebaseCoreServices.users.getUsersByIds`
 * rather than calling `userService` directly — this keeps peer-service
 * access flowing through the Phase 2.5 DI seam.
 */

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

    async getReplyEnrichmentsByIds(replyIds) {
        // Delegate to the reply-deps binding (apps/web mirror) — owns the
        // `enrichments/replies/items/{id}` namespace + schema validation.
        // See specs/data-separation.md § 3.
        const { firebaseReplyDependencies } = await import('./replies-dependencies');
        return firebaseReplyDependencies.getReplyEnrichmentsByIds(replyIds);
    },
};
