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
 * `mintSessionCookie` used to live here — the `adminAuth.createSessionCookie`
 * call behind apps/web's login. Identity phase 2 replaced the Firebase session
 * cookie with a JWT the BFF signs itself (`lib/auth/session-jwt.ts`), so it is
 * gone along with the route that called it.
 *
 * `mintCustomToken` followed it in **identity phase 4**. Its last caller was
 * `system-atproto-signin.ts`, minting a credential for apps/mobile to redeem
 * with `signInWithCustomToken`; mobile now carries the same opaque `vps_`
 * session every other client does, so nothing on the login path signs a token
 * with Firebase any more. That also retires the
 * `iam.serviceAccounts.signBlob` grant this file used to require — the BFF's
 * runtime service account no longer needs Service Account Token Creator for
 * authentication. (`apps/web`'s dev-only `/api/auth/e2e-login` still calls
 * `createCustomToken` through its own Admin SDK handle, and is not deployed.)
 *
 * What remains here is the auth-record lifecycle: creation, phone binding,
 * deletion, and revocation.
 */

/** Create an empty Firebase Auth record and return its uid. */
export async function createAuthUser(): Promise<string> {
    const userRecord = await getAdminAuth().createUser({});
    return userRecord.uid;
}

/**
 * Create the Firebase Auth record for a **caller-chosen** uid if it is absent.
 * Returns true when it created one.
 *
 * The odd one out in this module: every other function here lets Firebase pick
 * the uid, because in production nothing gets to name an identity. This exists
 * for the dev fixtures (`adapters/inbound/rest/system-dev.ts`), where the whole
 * point is that `dev-test-user-001` is the same account across an emulator
 * wipe, a seed run, and a Playwright spec.
 *
 * That is also why it is gated at the route rather than here: this function is
 * a plain Admin SDK call, and the "emulator only" judgment belongs where the
 * request arrives.
 *
 * Only `auth/user-not-found` means "create it" — a bare catch would turn a
 * transient Auth error into a create attempt, which is the shape of the bug
 * `findOrCreateAuthUserByPhone` documents above.
 */
export async function ensureAuthUser(
    uid: string,
    profile: { phoneNumber?: string; displayName?: string } = {},
): Promise<boolean> {
    const auth = getAdminAuth();

    try {
        await auth.getUser(uid);
        return false;
    } catch (err) {
        if ((err as { code?: string })?.code !== 'auth/user-not-found') throw err;
    }

    await auth.createUser({ uid, ...profile });
    return true;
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

/**
 * Mirror a rebuilt membership map into the user's org claims, dropping
 * `currentOrg` if this change removed the membership backing it.
 *
 * The sibling of {@link setActiveOrgClaims}: that one is the org-SWITCH path,
 * where the caller names the org to activate. This is the MEMBERSHIP-CHANGED
 * path, where the new active org is whatever the old one still validates to —
 * so the decision needs the existing claim, and belongs next to the read.
 *
 * Lives here rather than in `org-membership-sync.ts` because the Firebase Auth
 * SDK is confined to this module (`vox-pop/no-firebase-data-access` enforces
 * it). That boundary is what lets § 7 of the Cloudflare migration replace Auth
 * without touching the membership logic that calls this.
 *
 * @returns `false` when no auth record exists for `uid` — nothing was written.
 */
export async function syncOrgClaims(
    uid: string,
    orgs: Record<string, string>,
): Promise<boolean> {
    const auth = getAdminAuth();
    const existingUser = await auth.getUser(uid).catch(() => null);
    if (!existingUser) return false;

    const existingClaims = existingUser.customClaims || {};
    const currentOrg = existingClaims.currentOrg as string | undefined;

    await auth.setCustomUserClaims(uid, {
        ...existingClaims,
        currentOrg: currentOrg && orgs[currentOrg] ? currentOrg : null,
        orgs,
    });
    return true;
}
