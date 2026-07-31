import { getAdminDb } from '../../../lib/firebase-admin.js';
import { ProfileViewSchema } from 'shared/types/views';
import type { ProfileView } from 'shared/types/views';
import { logger } from '../../../lib/logger.js';

/**
 * Minimal user-profile read for the BFF.
 *
 * Organizations hydration needs a member's / inviter's `ProfileView` (member
 * cards, inviter name). Stance A (specs/archive/vox-pop-bff.md § "Identity ownership")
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

function handlesCollection() {
    return getAdminDb().collection('handles');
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

// ---------------------------------------------------------------------------
// Handle-addressed reads (Stream 4 F7 G3 — Stance A: the BFF owns the
// client-facing `/users` + `/resolve` identity surface natively over the
// `handles`/`users` collections it already writes). Ported from core-api's
// `users-dependencies` (resolveHandle / findProfileBy*Field / listAllHandles)
// + `UserService.getUserData`.
// ---------------------------------------------------------------------------

/** `handles/{handle}` → uid, or null. The `handles` collection is the handle
 *  source of truth (doc id = handle, body `{ uid }`); see `updateUserProfile`. */
async function resolveHandleToUid(handle: string): Promise<string | null> {
    const snap = await handlesCollection().doc(handle).get();
    if (!snap.exists) return null;
    return (snap.data()?.uid as string | undefined) ?? null;
}

/** First `users` doc whose `handle` field matches (legacy pre-`handles` docs). */
async function findProfileByHandleField(handle: string): Promise<ProfileView | null> {
    const snap = await usersCollection().where('handle', '==', handle).limit(1).get();
    if (snap.empty) return null;
    return parseProfileDoc(snap.docs[0]);
}

/** First `users` doc whose legacy `username` field matches. */
async function findProfileByUsernameField(username: string): Promise<ProfileView | null> {
    const snap = await usersCollection().where('username', '==', username).limit(1).get();
    if (snap.empty) return null;
    return parseProfileDoc(snap.docs[0]);
}

/**
 * Resolve a handle string to a full `ProfileView`, or null. Mirrors core-api's
 * `UserService.getUserData` fallback chain exactly:
 *   1. `handles/{handle}` (lowercased) → uid → profile (source of truth).
 *   2. legacy `users.handle` field query.
 *   3. legacy `users.username` field query.
 *   4. final fallback: treat the input as a raw uid (case-preserved — Firebase
 *      Auth uids are case-sensitive, so this uses the trimmed, NOT lowercased,
 *      input).
 */
export async function getUserProfileByHandle(handle: string): Promise<ProfileView | null> {
    const trimmedInput = handle ? handle.trim() : '';
    if (!trimmedInput) return null;
    // Reject path separators before they reach Firestore `.doc(...)` — a handle
    // containing `/` would be read as a nested doc/subcollection path (and the
    // uid fallback below feeds `trimmedInput` straight into `.doc()`). This is a
    // public, unauthenticated param, so treat a slash-bearing handle as simply
    // unresolvable rather than letting it form a document reference.
    if (trimmedInput.includes('/')) return null;
    const sanitized = trimmedInput.toLowerCase();

    const uid = await resolveHandleToUid(sanitized);
    if (uid) return loadUserProfile(uid);

    const byHandle = await findProfileByHandleField(sanitized);
    if (byHandle) return byHandle;

    const byUsername = await findProfileByUsernameField(sanitized);
    if (byUsername) return byUsername;

    return loadUserProfile(trimmedInput);
}

/**
 * The user's linked AT Protocol DID, or null when they have never completed the
 * OAuth ceremony. Written by both identity flows in `user-identity-write.ts`:
 * `setBlueskyIdentity` (connect) and `updateUserProfile` (login).
 *
 * Feeds `X-Antiphony-Acting-Actor-Did`, which Antiphony stamps as `authorDid`
 * on created posts (`specs/service-auth.md` in `bbthorson/antiphony`). Call it
 * through `actingIdentity()` (`lib/acting-identity.ts`) rather than directly —
 * that helper carries the rule about which paths may assert a DID at all.
 *
 * **Reads the raw document on purpose — do not route this through
 * `loadUserProfile()`.** `ProfileViewSchema` carries `showBlueskyPublicly`, and
 * `toPublicProfile` strips `bluesky` from the projection when it is false
 * (`packages/shared/types/views.ts`). That flag governs *profile display*: a
 * creator who keeps their Bluesky link off their public profile still authored
 * the post as that DID. Going through the view would silently drop the DID for
 * exactly those users — a wrong `authorDid` with no error anywhere.
 *
 * Deactivated docs are NOT excluded here (unlike `parseProfileDoc`). A
 * deactivated account can't reach a write path to begin with, and authorship of
 * an already-created record isn't a function of current account status.
 */
export async function getLinkedDid(uid: string): Promise<string | null> {
    if (!uid || !uid.trim()) return null;
    const doc = await usersCollection().doc(uid).get();
    const did = doc.data()?.bluesky?.did;
    return typeof did === 'string' && did.length > 0 ? did : null;
}

/**
 * Every public handle — sitemap enumeration. `.listDocuments()` fetches doc
 * references only (no body reads), matching core-api's cost-conscious impl.
 */
export async function listAllHandles(): Promise<string[]> {
    const refs = await handlesCollection().listDocuments();
    return refs.map((ref) => ref.id);
}
