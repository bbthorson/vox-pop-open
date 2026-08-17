import admin from 'firebase-admin';
import { getAdminDb } from '../../../lib/firebase-admin.js';
import { bindPhoneToAuthUser, findOrCreateAuthUserByPhone, revokeUserSessions } from './user-auth.js';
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
interface ProfileWriteDto {
    handle?: string;
    // Nullable on the four fields the settings form can clear, matching
    // `UpdateProfileRequestSchema` and the Postgres counterpart's DTO — the two
    // have to agree in shape because `lib/ports/bindings.ts` picks between them.
    // Firestore stores the nulls; this interface simply admits them now, where
    // before it under-described what the route already sent through.
    displayName?: string | null;
    bio?: string | null;
    avatarUrl?: string | null;
    website?: string | null;
    usageIntent?: string | null;
    links?: { label: string; url: string }[];
    showBlueskyPublicly?: boolean;
    email?: string;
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
 * That is now literal rather than aspirational: **both callers share this
 * function** — telephony and the web OTP gate (`auth-otp.ts`). Until
 * 2026-08-06 the OTP route had its own copy that seeded a different document
 * shape and mis-handled two error cases; if you are about to add a third
 * provisioning path for phone numbers, add it here instead.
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
    // Auth record first — `user-auth.ts` owns the lookup-miss and create-race
    // handling that makes this resolve to one uid per number.
    const uid = await findOrCreateAuthUserByPhone(phoneNumber);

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
 * Bind `phoneNumber` (E.164) to an EXISTING account.
 *
 * The counterpart to `ensureUserForPhone`, and the difference is the whole
 * point: that function asks "who owns this number?" and mints an identity if
 * nobody does. This one says "this number belongs to *this* uid" — the caller
 * already has a session (AT Protocol OAuth) and is adding a number to it.
 *
 * Mixing the two is how you silently fork an account in half, so the conflict
 * is checked rather than resolved: if the number is already on a DIFFERENT
 * Firebase Auth record, this throws `ConflictError`. Merging two identities is
 * a real operation with real consequences (whose replies, whose voicemails,
 * whose handle) and is not something to do as a side effect of a settings
 * form. Re-linking a number the caller already holds is a no-op success, so a
 * double-submit doesn't error.
 *
 * Writes both halves for the same reason `ensureUserForPhone` does: the read
 * path hydrates out of Firestore, and telephony resolves callers through the
 * Auth record, so a number on only one of them is invisible to the other.
 */
export async function linkPhoneToUser(uid: string, phoneNumber: string): Promise<void> {
    // The Auth-record half lives in `user-auth.ts` — the single module allowed
    // to hold the Firebase Auth SDK.
    const bound = await bindPhoneToAuthUser(uid, phoneNumber);
    if (!bound.ok) {
        throw new ConflictError('That phone number is already linked to a different account');
    }

    await usersCollection().doc(uid).set({ phoneNumber }, { merge: true });
}

/**
 * Delete the `users/` doc and any handle it claimed, for a signup that failed
 * partway through provisioning.
 *
 * Best-effort cleanup so the DID or phone number can be retried: callers log
 * a failure here and still report the original error, because a leftover
 * orphan is a smaller problem than masking why the signup broke.
 *
 * Batched rather than transactional — nothing else can be racing a uid that
 * was created seconds ago and never returned to a client.
 */
export async function purgeOrphanedUser(uid: string): Promise<void> {
    const db = getAdminDb();
    const userDoc = await usersCollection().doc(uid).get();
    const handle = userDoc.data()?.handle as string | undefined;

    const batch = db.batch();
    if (handle) {
        batch.delete(handlesCollection().doc(handle));
    }
    batch.delete(usersCollection().doc(uid));
    await batch.commit();
}

/**
 * Who owns `handle` right now, or null if nobody does. Reads the `handles/`
 * index (a doc per claimed handle), which is the same doc `claimHandle` writes
 * — so availability and the claim can never disagree about what "taken" means.
 */
export async function resolveHandleOwner(handle: string): Promise<string | null> {
    const doc = await handlesCollection().doc(handle).get();
    if (!doc.exists) return null;
    return (doc.data()?.uid as string | undefined) ?? null;
}

/**
 * Claim `handle` for `uid` (Stream 4 F7 H) — the write behind onboarding.
 * Idempotent: re-claiming a handle the viewer already holds is a no-op success,
 * which matters because a UI that re-POSTs on focus must not 409 the user out
 * of their own name.
 *
 * Throws `ConflictError` when someone else holds it.
 *
 * Two things the port off core-api deliberately dropped:
 *
 *   - **the default-org auto-join.** core-api quietly enrolled every new user
 *     into a `DEFAULT_ORG_ID` org (creating it on first sight). Nothing in the
 *     BFF or apps/web reads that membership, orgs are deferred, and a write
 *     nobody reads is just a doc to migrate later.
 *   - **the `domain` echo.** The one caller (`use-onboarding.ts`) types the
 *     response as `{handle, domain}` and uses neither field.
 *
 * The org-slug cross-check is KEPT: `GET /resolve/:handle` composes a user half
 * and an org half, so a handle equal to an existing org slug makes that lookup
 * ambiguous. It runs outside the transaction because Firestore's Admin SDK
 * can't run a `where` query inside one — the race (an org claiming this slug in
 * the microseconds between check and commit) is real but negligible, and was
 * the same in core-api.
 */
export async function claimHandle(uid: string, handle: string): Promise<void> {
    const db = getAdminDb();

    const orgQuery = await db.collection('organizations').where('slug', '==', handle).limit(1).get();
    if (!orgQuery.empty) {
        throw new ConflictError('Handle is already taken');
    }

    await db.runTransaction(async (t) => {
        const handleRef = handlesCollection().doc(handle);
        const userRef = usersCollection().doc(uid);

        // Every read before every write — a Firestore transaction requirement.
        const [handleDoc, userDoc] = await Promise.all([t.get(handleRef), t.get(userRef)]);
        const oldHandle = userDoc.data()?.handle as string | undefined;

        if (handleDoc.exists) {
            if (handleDoc.data()?.uid !== uid) {
                throw new ConflictError('Handle is already taken');
            }
            // Already ours — leave the handle doc alone so `createdAt` survives.
        } else {
            t.set(handleRef, { uid, createdAt: admin.firestore.Timestamp.now() });
        }

        // Rename: release the old handle so it can be reclaimed. Skipped on a
        // first claim (no prior handle) and on a no-op re-affirm (same handle).
        if (oldHandle && oldHandle !== handle) {
            t.delete(handlesCollection().doc(oldHandle));
        }

        t.set(userRef, { handle, updatedAt: admin.firestore.Timestamp.now() }, { merge: true });
    });
}

/**
 * Soft-delete: deactivate the account, release the handle, and invalidate every
 * session. Content (posts, replies, People rows) is deliberately left intact —
 * this is "deactivate", not "erase", and a hard delete of an author would leave
 * dangling references in Antiphony, which has no idea Vox Pop users exist.
 *
 * The Firestore half is transactional so we can't land in the state where the
 * user is deactivated but still holds their handle (or vice versa). Token
 * revocation runs after: it's not a Firestore op, it's idempotent, and a
 * failure there leaves a deactivated user with a live session that expires on
 * its own — strictly better than rolling back the deactivation.
 *
 * `set(…, {merge:true})` rather than `update()`: a user who signed in but never
 * finished onboarding has an auth record and **no `users/` doc**, and `update()`
 * throws NOT_FOUND on a missing doc. That would 500 the one request whose whole
 * point is to let someone leave — and leave their refresh tokens live, since the
 * revoke never runs. Deactivating a profile that was never written is a
 * perfectly coherent thing to ask for.
 */
export async function deactivateUser(uid: string): Promise<void> {
    const db = getAdminDb();

    await db.runTransaction(async (t) => {
        const userRef = usersCollection().doc(uid);
        const userDoc = await t.get(userRef);
        const handle = userDoc.data()?.handle as string | undefined;

        t.set(
            userRef,
            {
                status: 'deactivated',
                deactivatedAt: admin.firestore.FieldValue.serverTimestamp(),
                // Only when we're the ones creating the doc — never restamp an
                // existing account's identity fields on the way out.
                ...(userDoc.exists ? {} : { id: uid, createdAt: admin.firestore.Timestamp.now() }),
            },
            { merge: true },
        );

        if (handle) {
            t.delete(handlesCollection().doc(handle));
        }
    });

    await revokeUserSessions(uid);
}

/**
 * Set a user's paid tier, recording **how** it was set.
 *
 * This is the only writer of `UserRecord.tier` in the tree. Until it landed,
 * nothing wrote the field at all, which meant every gate in
 * `docs/features.yaml` was closed for every account and call forwarding was
 * live-but-unreachable.
 *
 * Writes the whole provenance cluster together — `tier`, `tierSource`,
 * `tierGrantedAt`, `tierGrantedBy` — because a `tier` without a `tierSource` is
 * exactly the state the schema's docblock warns about: a mistaken grant becomes
 * indistinguishable from a paid subscription, and reconciling against billing
 * turns into guesswork. Callers cannot set one without the others.
 *
 * `grantedBy` is only meaningful for a `manual_grant`, so it is cleared (not
 * left stale) on any other source. A `stripe`-sourced tier attributed to an
 * admin uid would misreport who is responsible for the entitlement.
 *
 * There is deliberately **no expiry** — see the `tierSource` docblock in
 * `packages/shared/types/records.ts`. A downgrade flips `tier` back to `'free'`
 * through this same function.
 *
 * `set(…, {merge:true})` for the same reason `deactivateUser` uses it: an
 * account can exist in Firebase Auth with no `users/` doc yet, and `update()`
 * throws NOT_FOUND on a missing doc. Granting a tier to someone mid-onboarding
 * is coherent, and 500ing on it would be a confusing operator experience.
 */
export async function setUserTier(
    uid: string,
    tier: 'free' | 'creator_pro',
    source: 'manual_grant' | 'stripe',
    grantedBy?: string,
): Promise<void> {
    await usersCollection().doc(uid).set(
        {
            tier,
            tierSource: source,
            tierGrantedAt: admin.firestore.FieldValue.serverTimestamp(),
            // Clear rather than omit: omitting under merge:true would leave a
            // previous grant's admin uid attached to a Stripe-sourced tier.
            tierGrantedBy: grantedBy ?? admin.firestore.FieldValue.delete(),
        },
        { merge: true },
    );
}

/**
 * Unlink the AT Proto identity from a profile (the Settings "disconnect"
 * button). `FieldValue.delete()` REMOVES the key rather than nulling it —
 * `findUserByDid` queries `where('bluesky.did', '==', did)`, and a lingering
 * `bluesky: { did: null }` would leave a shape that read paths must then
 * defend against. A disconnected account should look like one that never
 * connected.
 *
 * Does not touch the PDS-side OAuth session; that's the PDS's to revoke.
 */
export async function removeBlueskyIdentity(uid: string): Promise<void> {
    await usersCollection()
        .doc(uid)
        .update({ bluesky: admin.firestore.FieldValue.delete() });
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
