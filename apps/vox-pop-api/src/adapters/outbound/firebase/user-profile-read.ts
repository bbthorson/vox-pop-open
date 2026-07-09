import { getAdminDb } from '../../../lib/firebase-admin.js';
import { ProfileViewSchema } from 'shared/types/views';
import type { ProfileView } from 'shared/types/views';
import { logger } from '../../../lib/logger.js';

/**
 * Minimal user-profile read for the BFF.
 *
 * Organizations hydration needs a member's / inviter's `ProfileView` (member
 * cards, inviter name). Stance A (specs/vox-pop-bff.md § "Identity ownership")
 * puts the whole `/users` surface on the BFF eventually; until that family
 * migrates, this is the single read slice the org routes need — extracted here
 * (rather than proxied to Antiphony per member, which would N+1 the org member
 * list) so the org endpoints stay natively served.
 *
 * Trimmed parity with `apps/core-api`'s `parseProfileFromDoc` /
 * `getProfileByUid`: deactivated docs read as absent, and a legacy doc that
 * fails `ProfileViewSchema` falls back to a loose shape rather than erroring.
 */

function usersCollection() {
    return getAdminDb().collection('users');
}

/**
 * Best-effort profile construction when `ProfileViewSchema.safeParse` fails on
 * stored data — legacy docs predate the schema, so build a minimal ProfileView
 * rather than dropping the member. Mirrors core-api's `fallbackProfile`.
 */
function fallbackProfile(userData: FirebaseFirestore.DocumentData, id: string): ProfileView {
    return {
        ...userData,
        id,
        stats: userData.stats || { followers: 0, following: 0, prompts: 0 },
    } as unknown as ProfileView;
}

/**
 * Parse one `users/{uid}` snapshot into a `ProfileView`, or null when the doc
 * is missing / empty / deactivated. Shared by the single and batched loaders so
 * both apply identical missing/deactivated/schema-fallback rules.
 */
function parseProfileDoc(doc: FirebaseFirestore.DocumentSnapshot): ProfileView | null {
    if (!doc.exists) return null;
    const userData = doc.data();
    if (!userData) return null;
    if (userData.status === 'deactivated') return null;

    const result = ProfileViewSchema.safeParse({ ...userData, id: doc.id });
    if (result.success) return result.data;

    logger.error(
        { docId: doc.id, issues: result.error.issues },
        '[bff/user-profile-read] schema validation failed; falling back to loose shape',
    );
    return fallbackProfile(userData, doc.id);
}

/** Load a single user profile by UID, or null if missing / deactivated. */
export async function loadUserProfile(uid: string): Promise<ProfileView | null> {
    if (!uid || !uid.trim()) return null;
    return parseProfileDoc(await usersCollection().doc(uid).get());
}

/**
 * Batched profile load for the composed reply reads (Stream 4 F4 identity
 * hydration) — one `getAll` round trip regardless of page size (never hydrate
 * in a loop), same posture as `getPromptAppStates`. Missing / deactivated uids
 * are simply absent from the returned map; blank ids and duplicates are dropped
 * before the fetch.
 */
export async function loadUserProfiles(uids: string[]): Promise<Map<string, ProfileView>> {
    const result = new Map<string, ProfileView>();
    if (uids.length === 0) return result;

    const uniqueIds = Array.from(new Set(uids.filter((id) => id && id.trim())));
    if (uniqueIds.length === 0) return result;

    const col = usersCollection();
    const docs = await getAdminDb().getAll(...uniqueIds.map((id) => col.doc(id)));
    for (const doc of docs) {
        const profile = parseProfileDoc(doc);
        if (profile) result.set(doc.id, profile);
    }
    return result;
}
