import { getAdminAuth } from '../../../lib/firebase-admin.js';

/**
 * Firebase **Auth-record** operations for the BFF — custom tokens, custom
 * claims, and the auth-user lifecycle. Extracted from the inbound REST layer
 * (`docs/tech-debt.md` § Architecture Drift #7).
 *
 * Split from `user-identity-write.ts` by what they touch, not by flow: that
 * module owns the `users` / `handles` **Firestore** documents (and reaches for
 * Auth only where a write spans both, as `ensureUserForPhone` does). This one
 * owns the Firebase Auth record on its own.
 *
 * `mintSessionCookie` is here rather than inline in its route even though that
 * route does nothing else: the value of "no Firebase SDK in the inbound layer"
 * is that it's a bright line a lint rule can hold, and one sanctioned
 * exception costs more than the one line of indirection saves. Error
 * *interpretation* still belongs to the route — see that function's note.
 */

/**
 * Mint a `signInWithCustomToken` credential for a uid.
 *
 * **Ops precondition:** requires the runtime service account to hold
 * `iam.serviceAccounts.signBlob` (role: Service Account Token Creator). The
 * BFF runs on Cloud Run as `firebase-app-hosting-compute@…`; without the role
 * every call here fails in prod.
 */
export async function mintCustomToken(uid: string): Promise<string> {
    return getAdminAuth().createCustomToken(uid);
}

/** Create an empty Firebase Auth record and return its uid. */
export async function createAuthUser(): Promise<string> {
    const userRecord = await getAdminAuth().createUser({});
    return userRecord.uid;
}

/**
 * Find the Firebase Auth record keyed to a phone number (E.164), creating it if
 * absent, and return its uid.
 *
 * Firebase phone-auth keys users on the number itself, which is what lets a
 * voicemail and a web OTP sign-in from the same number resolve to one identity.
 * The caller pairs this with the `users/{uid}` document —
 * see `user-identity-write.ts` → `ensureUserForPhone`.
 *
 * Two failure modes are handled rather than propagated, and the narrowness
 * matters in both:
 *
 *   - **Lookup miss.** Only `auth/user-not-found` means "create one". A bare
 *     `catch` here would turn a transient Firebase error into a duplicate
 *     account for an existing user — which is exactly the bug the phone-OTP
 *     route shipped with until 2026-08-06.
 *   - **Create race.** Two calls from one number landing together: the loser
 *     gets `auth/phone-number-already-exists` and re-reads, because it wants
 *     the winner's uid, which is by definition the right answer.
 */
export async function findOrCreateAuthUserByPhone(phoneNumber: string): Promise<string> {
    const auth = getAdminAuth();

    try {
        return (await auth.getUserByPhoneNumber(phoneNumber)).uid;
    } catch (err) {
        if ((err as { code?: string })?.code !== 'auth/user-not-found') throw err;
    }

    try {
        return (await auth.createUser({ phoneNumber })).uid;
    } catch (createErr) {
        if ((createErr as { code?: string })?.code !== 'auth/phone-number-already-exists') {
            throw createErr;
        }
        return (await auth.getUserByPhoneNumber(phoneNumber)).uid;
    }
}

/**
 * Bind `phoneNumber` to the auth record for `uid`.
 *
 * The Auth-record half of `linkPhoneToUser` (`user-identity-write.ts`), which
 * owns the matching `users/` doc write. It lives here because this module is
 * the one place allowed to touch the Firebase Auth SDK — a lint rule holds that
 * line, and it is the reason this isn't just three inline calls at the caller.
 *
 * Returns a discriminated result rather than throwing, because "somebody else
 * already has this number" is an expected outcome the route answers with a 409,
 * not an exception. Two ways to reach it:
 *
 *   - the lookup finds the number on a different uid;
 *   - the lookup finds nothing, but another request claims it before our write
 *     lands (`auth/phone-number-already-exists`).
 *
 * Both mean the same thing to the caller, so they collapse to one reason.
 * A number the caller already holds is a no-op success — a double-submit must
 * not error.
 */
export async function bindPhoneToAuthUser(
    uid: string,
    phoneNumber: string,
): Promise<{ ok: true } | { ok: false; reason: 'in-use' }> {
    const auth = getAdminAuth();

    const existing = await auth.getUserByPhoneNumber(phoneNumber).catch((err: { code?: string }) => {
        if (err?.code === 'auth/user-not-found') return null;
        throw err;
    });

    if (existing) {
        return existing.uid === uid ? { ok: true } : { ok: false, reason: 'in-use' };
    }

    try {
        await auth.updateUser(uid, { phoneNumber });
        return { ok: true };
    } catch (err) {
        if ((err as { code?: string })?.code === 'auth/phone-number-already-exists') {
            return { ok: false, reason: 'in-use' };
        }
        throw err;
    }
}

/**
 * Invalidate every live session for a uid.
 *
 * Called after a deactivation commits, never inside the transaction: it isn't a
 * Firestore op, it's idempotent, and a failure here leaves a deactivated user
 * with a session that expires on its own — strictly better than rolling back
 * the deactivation.
 */
export async function revokeUserSessions(uid: string): Promise<void> {
    await getAdminAuth().revokeRefreshTokens(uid);
}

/**
 * Delete a Firebase Auth record. Used to roll back a half-provisioned signup;
 * callers treat failure as non-fatal and log it.
 */
export async function deleteAuthUser(uid: string): Promise<void> {
    await getAdminAuth().deleteUser(uid);
}

/**
 * Exchange a Firebase ID token for a session-cookie value.
 *
 * Throws whatever the SDK throws, deliberately unwrapped: a rejected token
 * surfaces as an `auth/*` error code, and the calling route maps that to a 400
 * with an `INVALID_ID_TOKEN` discriminator while letting anything else (an
 * outage, a network fault) escape as a 500. Deciding which failures are the
 * client's fault is an HTTP concern, so it stays with the route.
 */
export async function mintSessionCookie(idToken: string, expiresInMs: number): Promise<string> {
    return getAdminAuth().createSessionCookie(idToken, { expiresIn: expiresInMs });
}

/**
 * Set the active-org custom claims, preserving every other claim on the
 * record.
 *
 * The read-modify-write lives here rather than in the route because dropping
 * it is silent and expensive: a user may carry admin flags or other
 * project-specific claims set outside this path, and a bare
 * `setCustomUserClaims` replaces the whole object rather than merging it.
 * Keeping the invariant next to the call is what stops a future caller from
 * reintroducing that.
 */
export async function setActiveOrgClaims(
    uid: string,
    currentOrg: string | null,
    orgs: Record<string, string>,
): Promise<void> {
    const auth = getAdminAuth();
    const existingUser = await auth.getUser(uid);
    const existingClaims = existingUser.customClaims || {};

    await auth.setCustomUserClaims(uid, {
        ...existingClaims,
        currentOrg,
        orgs,
    });
}
