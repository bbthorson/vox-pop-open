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

/** Load a single user profile by UID, or null if missing / deactivated. */
export async function loadUserProfile(uid: string): Promise<ProfileView | null> {
    if (!uid || !uid.trim()) return null;
    const doc = await usersCollection().doc(uid).get();
    if (!doc.exists) return null;
    const userData = doc.data();
    if (!userData) return null;
    if (userData.status === 'deactivated') return null;

    const combined = { ...userData, id: doc.id };
    const result = ProfileViewSchema.safeParse(combined);
    if (result.success) return result.data;

    logger.error(
        { docId: doc.id, issues: result.error.issues },
        '[bff/user-profile-read] schema validation failed; falling back to loose shape',
    );
    return fallbackProfile(userData, doc.id);
}
