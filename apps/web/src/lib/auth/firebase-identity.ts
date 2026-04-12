import 'server-only';
import { getAdminDb } from '@/lib/firebase/admin';
import type { IdentityResolver } from 'shared/types/identity';
import type { ProfileViewBasic } from 'shared/types';

/**
 * Firebase implementation of the IdentityResolver interface.
 *
 * Resolves handles via the `handles` collection and user data via
 * the `users` collection. This will be swapped for an AT Protocol
 * PDS-backed resolver when federation is implemented.
 */
export class FirebaseIdentityResolver implements IdentityResolver {
    private get db() {
        return getAdminDb();
    }

    /** Resolve a handle string to a user ID. Uses the handles collection for O(1) lookup. */
    async resolveHandle(handle: string): Promise<string | null> {
        const normalizedHandle = handle.toLowerCase().trim();
        const handleDoc = await this.db.collection('handles').doc(normalizedHandle).get();

        if (!handleDoc.exists) {
            return null;
        }

        const data = handleDoc.data();
        return data?.uid ?? null;
    }

    /** Resolve a user ID to a basic profile view (public data only). */
    async resolveId(id: string): Promise<ProfileViewBasic | null> {
        const userDoc = await this.db.collection('users').doc(id).get();

        if (!userDoc.exists) {
            return null;
        }

        const data = userDoc.data();
        if (!data) return null;

        // Return only the BasicProfile fields
        return {
            id: userDoc.id,
            handle: data.handle ?? '',
            displayName: data.displayName ?? data.handle ?? '',
            avatarUrl: data.avatarUrl ?? null,
            bio: data.bio ?? null,
            stats: data.stats ?? { promptCount: 0, replyCount: 0, followerCount: 0, followingCount: 0 },
            badges: data.badges ?? [],
            isVerified: data.isVerified ?? false,
        };
    }

    /** Verify that a handle belongs to a given user ID. */
    async verifyHandleOwnership(handle: string, id: string): Promise<boolean> {
        const resolvedId = await this.resolveHandle(handle);
        return resolvedId === id;
    }
}

// Singleton instance
export const identityResolver = new FirebaseIdentityResolver();
