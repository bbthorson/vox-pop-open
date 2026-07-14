import admin from 'firebase-admin';
import { getAdminDb, getAdminAuth } from '../../../lib/firebase-admin.js';
import { ConflictError } from 'shared/errors';

/**
 * Identity write surface for the BFF — the `users` / `handles` mutations
 * behind the AT Proto connect + login flows (Stream 4 F7 A2). Ported off
 * the retiring core-api (`packages/core` UserService +
 * `users-dependencies.ts`), trimmed to exactly what the two system routes
 * need: DID lookup, first-sight user stub, identity link, and the
 * transactional handle swap that `atproto/signin` uses to claim a handle
 * for a brand-new user.
 *
 * Same Firestore collections (`users`, `handles`) and same shapes as the
 * read side in `user-profile-read.ts`, so there is no data migration —
 * apps/web only swaps its base URL.
 *
 * NOTE (A2 decision, Brad 2026-07-13): unlike core-api's
 * `ensureUserExists`, this does NOT seed a General Inbox prompt. Post-F6
 * the BFF reads prompts from Antiphony posts, so a legacy `prompts/inbox_*`
 * seed would be invisible to every BFF read path. Inbox creation is
 * deferred to first telephony use (Stream C).
 */

function usersCollection() {
    return getAdminDb().collection('users');
}

function handlesCollection() {
    return getAdminDb().collection('handles');
}

/**
 * Minimal profile-write shape for the transactional update. The signin
 * flow sets `handle` + `displayName` + `bluesky` in one shot so the handle
 * claim and the identity link commit atomically; the remaining fields are
 * set internally by the transaction (first-time init + `updatedAt`). Kept
 * local rather than importing core's `UpdateProfileDto` so the BFF stays
 * decoupled from the retiring `@antiphony/core` ports.
 */
export interface ProfileWriteDto {
    handle?: string;
    displayName?: string;
    updatedAt?: Date;
    id?: string;
    createdAt?: Date;
    // Linked AT Proto identity. Written in the same transaction as the
    // handle claim (see signin flow) so a handle is never claimed without
    // its identity link. The standalone `setBlueskyIdentity` covers the
    // connect flow, where the user + handle already exist.
    bluesky?: { handle: string; did: string };
}

/** Find a user's uid by their linked AT Proto DID, or null if none. */
export async function findUserByDid(did: string): Promise<string | null> {
    const snap = await usersCollection().where('bluesky.did', '==', did).limit(1).get();
    if (snap.empty) return null;
    return snap.docs[0].id;
}

/**
 * Create a minimal user document on first sight. Returns true if it
 * created the doc, false if it already existed.
 *
 * Uses `create()` (not `get()` + `set()`) to close the TOCTOU race where
 * two concurrent signins for the same uid both see the doc missing and
 * both write. `create()` fails with ALREADY_EXISTS (gRPC code 6), which we
 * map to "already exists → false".
 */
export async function ensureUserStub(uid: string): Promise<boolean> {
    const userRef = usersCollection().doc(uid);
    try {
        await userRef.create({
            id: uid,
            handle: '',
            createdAt: admin.firestore.Timestamp.now(),
            stats: { followers: 0, following: 0, prompts: 0 },
        });
        return true;
    } catch (err) {
        const code = (err as { code?: number })?.code;
        if (code === 6) return false; // ALREADY_EXISTS
        throw err;
    }
}

/**
 * Find (or mint) the Vox Pop identity behind a phone number, in E.164.
 *
 * **This is what makes a voicemail a real reply from a real person** (Stream 4
 * F7 C). A caller who leaves a voicemail has no session and never will — but
 * they have a phone number, and Firebase phone-auth already keys its users on
 * exactly that. So `getUserByPhoneNumber` hands back **the same uid the web OTP
 * gate would mint for that number**: leave a voicemail today and reply through
 * the embed tomorrow, and both land under one identity, in one People row.
 *
 * That equivalence is the whole reason this lives here rather than telephony
 * synthesizing an id of its own — the pre-F7 code wrote every anonymous caller
 * as the literal string `guest_sip`, which has no `users/` doc, hydrates to
 * nothing in the inbox, and collapses every stranger who ever called into one
 * meaningless "person".
 *
 * The `users/{uid}` doc is seeded alongside the auth record because the read
 * path (`user-profile-read.ts` → `resolveReplierIdentities`) hydrates replies
 * out of Firestore, not out of Firebase Auth: an auth user with no doc reads
 * back as a missing profile.
 *
 * Races (two calls from the same number landing at once) resolve through
 * `createUser`'s `auth/phone-number-already-exists`, which we re-read rather
 * than fail on — the loser of the race wants the winner's uid, which is by
 * definition the right answer.
 */
export async function ensureUserForPhone(phoneNumber: string): Promise<string> {
    const auth = getAdminAuth();

    let uid: string;
    try {
        uid = (await auth.getUserByPhoneNumber(phoneNumber)).uid;
    } catch (err) {
        if ((err as { code?: string })?.code !== 'auth/user-not-found') throw err;
        try {
            uid = (await auth.createUser({ phoneNumber })).uid;
        } catch (createErr) {
            // Lost a race with a concurrent call from the same number — the
            // record now exists, so read it back instead of surfacing a conflict.
            if ((createErr as { code?: string })?.code !== 'auth/phone-number-already-exists') {
                throw createErr;
            }
            uid = (await auth.getUserByPhoneNumber(phoneNumber)).uid;
        }
    }

    // The doc write runs on EVERY inbound call, so it has to be safe against a
    // caller who has since become a full user: seed the stub on first sight,
    // otherwise only ever ADD the phone number. Never rewrite `handle`,
    // `displayName`, or `createdAt` on an existing account.
    const ref = usersCollection().doc(uid);
    await getAdminDb().runTransaction(async (t) => {
        const snap = await t.get(ref);
        if (!snap.exists) {
            t.set(ref, {
                id: uid,
                handle: '',
                phoneNumber,
                createdAt: admin.firestore.Timestamp.now(),
                stats: { followers: 0, following: 0, prompts: 0 },
            });
            return;
        }
        if (snap.data()?.phoneNumber !== phoneNumber) {
            t.set(ref, { phoneNumber }, { merge: true });
        }
    });

    return uid;
}

/**
 * Write the AT Protocol identity onto a user's profile.
 *
 * `update` requires the user doc to exist (Firestore throws NOT_FOUND /
 * code 5 otherwise) — that matches the pre-port semantics: this fires for
 * an already-provisioned user, so a missing doc is a genuine error the
 * route surfaces as 404.
 */
export async function setBlueskyIdentity(
    uid: string,
    identity: { handle: string; did: string },
): Promise<void> {
    await usersCollection().doc(uid).update({ bluesky: identity });
}

/**
 * Atomically update a user profile. A handle change triggers an in-transaction
 * claim-and-release against the `handles` collection; a collision throws
 * `ConflictError`. New users get `id` + `createdAt` seeded on first write.
 *
 * Ported verbatim from core-api's `users-dependencies.updateUserProfile`.
 */
export async function updateUserProfile(uid: string, updates: ProfileWriteDto): Promise<void> {
    const db = getAdminDb();
    await db.runTransaction(async (t) => {
        const userRef = usersCollection().doc(uid);
        const userDoc = await t.get(userRef);
        const currentData = userDoc.data() || {};

        // Handle swap — atomic check + claim + release. Throws
        // ConflictError if the requested handle is taken by someone else.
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

        const finalUpdates: ProfileWriteDto = { ...updates, updatedAt: new Date() };

        // First-time initialization — set id/createdAt for new users.
        if (!currentData.createdAt) {
            finalUpdates.id = uid;
            finalUpdates.createdAt = new Date();
        }

        t.set(userRef, finalUpdates, { merge: true });
    });
}
