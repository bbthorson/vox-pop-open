import admin from 'firebase-admin';
import { getAdminDb } from '../../../lib/firebase-admin.js';
import { ensureAuthUser } from './user-auth.js';

/**
 * Firestore/Auth writes behind the emulator-only dev fixture endpoint
 * (`adapters/inbound/rest/system-dev.ts`).
 *
 * ## Why this is its own module rather than three lines in `user-identity-write.ts`
 *
 * It writes the same `users` / `handles` documents that module owns, so putting
 * it there would have been the obvious move. It is deliberately separate for
 * two reasons:
 *
 *   - **It is deletable.** This whole file exists to serve local development.
 *     Nothing in production imports it, and the day the dev shortcut changes
 *     shape, the blast radius is one file rather than a diff inside the module
 *     that provisions real identities.
 *   - **Its semantics are different.** `ensureUserForPhone` and friends resolve
 *     "who is this?" from evidence. This resolves nothing — the caller names
 *     the uid. That is a capability production must never have, and mixing it
 *     into the identity module is how it eventually gets called from there.
 *
 * ## Create-if-absent, never update
 *
 * The transaction below writes only when the doc is missing. That is the same
 * rule `apps/web`'s dev-login route carried before this moved (Drift #8), and
 * it exists for a specific reason: `tier` and its provenance are owned by
 * `seed-dev-data.mjs` and by `setUserTier`. A login shortcut that rewrote the
 * user doc on every call would silently reset a seeded `creator_pro` fixture
 * back to a bare stub, and the "pro" half of every gate test would stop
 * reproducing — with nothing in the diff to explain why.
 */

export interface DevUserFixture {
    uid: string;
    handle?: string;
    displayName?: string;
    phoneNumber?: string;
}

/**
 * Ensure the Firebase Auth record and `users/{uid}` document for a dev fixture
 * identity exist. Returns whether this call created the Firestore document.
 *
 * The document shape mirrors `ensureUserStub` in `user-identity-write.ts`
 * (`id` / `handle` / `createdAt` / `stats`), so a fixture user hydrates through
 * the same read path a real one does. A fixture shaped unlike production is a
 * fixture that tests the wrong thing.
 *
 * ## Omitting `handle` is a mode, not a smaller version of the same thing
 *
 * With a handle: a complete profile, plus the `handles/{handle}` reverse index.
 * That is dev-login's case — a fixture you can sign in as and browse.
 *
 * Without one: the **unonboarded** state — a `users/{uid}` document whose
 * `handle` is `''`. That is the state production actually produces, because the
 * BFF's signin path calls `ensureUserStub` the moment it first sees a uid, and
 * it is the one Playwright's route-protection spec needs: `(dashboard)/layout`
 * sends a profile with no handle to `/onboard`.
 *
 * Note what it is *not*: an Auth record with no document at all. That state
 * bounces to `/login` instead, via `requireProfile`, and nothing in production
 * creates it — so there is no mode here that produces it.
 */
export async function ensureDevUser(fixture: DevUserFixture): Promise<{ created: boolean }> {
    const { uid, handle, displayName, phoneNumber } = fixture;

    await ensureAuthUser(uid, {
        ...(phoneNumber ? { phoneNumber } : {}),
        ...(displayName ? { displayName } : {}),
    });

    const db = getAdminDb();
    const userRef = db.collection('users').doc(uid);

    const created = await db.runTransaction(async (t) => {
        const snap = await t.get(userRef);
        if (snap.exists) return false;

        t.set(userRef, {
            id: uid,
            // `''` is the unonboarded marker the dashboard layout keys on —
            // see the note above. Never `undefined`: the field has to exist for
            // `!profile.handle` to mean "not onboarded yet" rather than
            // "document written by something that forgot the field".
            handle: handle ?? '',
            ...(displayName ? { displayName } : {}),
            ...(phoneNumber ? { phoneNumber } : {}),
            createdAt: admin.firestore.Timestamp.now(),
            stats: { followers: 0, following: 0, prompts: 0 },
        });

        // The reverse index, which the pre-move dev-login route did NOT write.
        // Without it `/@devtester` resolves to nothing, so a fixture created by
        // the login shortcut (rather than by the seed script) was reachable
        // from the dashboard and invisible from its own public page.
        if (handle) {
            t.set(db.collection('handles').doc(handle), { uid }, { merge: true });
        }

        return true;
    });

    return { created };
}
