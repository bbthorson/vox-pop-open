import { randomBytes } from 'node:crypto';
import { getSql } from '../../../lib/neon.js';
import { z } from 'zod';
import { parseRows, UidRowSchema } from '../../../lib/sql-rows.js';
import { blindIndex, sealPii } from '../../../lib/pii-crypto.js';

/**
 * The user **directory**: create, look up, bind and revoke the identity behind
 * a uid. Every identity *provider* is ours — atproto OAuth, phone OTP over
 * Twilio, dev-login — and sessions are Ed25519 JWTs this service signs itself,
 * so what is left to store is a directory whose only interesting field is a
 * phone number.
 *
 * The number is never stored or matched in plaintext: lookups go through its
 * keyed blind index (`phone_hash`) and the value itself is AES-GCM ciphertext
 * bound to the uid (`phone_ciphertext`). See `lib/pii-crypto.ts`.
 *
 * ## One row, two modules
 *
 * The directory and the profile are the same `users` row. This file holds the
 * directory operations (create, phone binding, revocation) and
 * `user-identity-write.ts` holds the profile and handle writes; merging the two
 * would be a reasonable cleanup, since no store boundary justifies the split.
 *
 * Because they are one row, `ensureUserForPhone` and `linkPhoneToUser` each
 * make a single write — one row cannot disagree with itself.
 *
 * ## No custom claims
 *
 * There is no per-user claims store: `session-verifier.ts` verifies our own
 * JWT, and `currentOrg` rides in that JWT, minted by `system-auth-mint.ts`. If
 * org switching ever needs to take effect, it re-mints; it does not write a
 * claim nothing reads. See the note at `POST /users/switch-org`.
 */

/** `pg` and PGlite both surface SQLSTATE on `.code`. */
const UNIQUE_VIOLATION = '23505';

function isUniqueViolation(err: unknown, constraint?: string): boolean {
    if (typeof err !== 'object' || err === null) return false;
    const { code, constraint: hit } = err as { code?: string; constraint?: string };
    if (code !== UNIQUE_VIOLATION) return false;
    return constraint === undefined || hit === undefined || hit === constraint;
}

/**
 * Mint an opaque user id.
 *
 * 28 characters of `[A-Za-z0-9]` — the shape of the ids that originated as
 * Firebase uids — and the shape is deliberate on both counts:
 *
 *  - **28 alphanumerics, no separators.** `person_enrichments` used to key on
 *    the string `${viewerUid}_${targetUid}` and match viewers by prefix, which
 *    0002 records as a real (if never-fired) cross-viewer read: a uid containing
 *    `_` breaks the separator. That table is a composite key now, but the
 *    composite *id* is still rebuilt as a concatenation for the record's `id`
 *    field, and `targetUidFromId` still splits on `_`. Minting a uid with a
 *    separator in it would re-arm a bug the port disarmed.
 *  - **Not a UUID.** § 7 item 2 is emphatic that the uid is not re-keyed, and
 *    that applies forwards as well as backwards: a directory holding 28-char
 *    alphanumeric ids and 36-char hyphenated UUIDs invites exactly the "let's
 *    normalise these" project the spec rules out. New ids look like old ids
 *    because the id is an opaque string whose provenance stopped mattering.
 *
 * `randomBytes` rather than `Math.random`: this is an identifier that ends up in
 * URLs and in the `sub` of a session JWT.
 */
const UID_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const UID_LENGTH = 28;

export function newUid(): string {
    // Rejection-free: 62 does not divide 256, so a plain modulo would bias the
    // first 8 letters. 256 % 62 = 8, and the bias is ~3% on those — irrelevant
    // for collision resistance across a 62^28 space, but taking 6 bits and
    // masking to 62 costs nothing and avoids having to justify it.
    const out: string[] = [];
    while (out.length < UID_LENGTH) {
        for (const byte of randomBytes(UID_LENGTH)) {
            if (byte >= 248) continue; // 248 = 4 * 62; keeps the modulo uniform
            out.push(UID_ALPHABET[byte % 62]!);
            if (out.length === UID_LENGTH) break;
        }
    }
    return out.join('');
}

/** Create an empty user record and return its uid. */
export async function createAuthUser(): Promise<string> {
    const uid = newUid();
    await getSql()`INSERT INTO users (uid) VALUES (${uid})`;
    return uid;
}

/**
 * Create the record for a **caller-chosen** uid if it is absent. Returns true
 * when it created one.
 *
 * The odd one out in this module: everywhere else the store picks the uid,
 * because in production nothing gets to name an identity. This exists for the
 * dev fixtures (`adapters/inbound/rest/system-dev.ts`), where the whole point is
 * that `dev-test-user-001` is the same account across a database wipe, a seed
 * run, and a Playwright spec.
 *
 * That is also why it is gated at the route rather than here: this is a plain
 * insert, and the "emulator only" judgment belongs where the request arrives.
 *
 * `ON CONFLICT DO NOTHING` rather than a probe-then-insert, so a transient read
 * error can never turn into a create attempt.
 */
export async function ensureAuthUser(
    uid: string,
    profile: { phoneNumber?: string; displayName?: string } = {},
): Promise<boolean> {
    const phone = await sealPii('users.phone', uid, profile.phoneNumber);
    const rows = parseRows(UidRowSchema, await getSql()`
        INSERT INTO users (uid, phone_hash, phone_ciphertext, display_name)
        VALUES (${uid}, ${phone.hash}, ${phone.ciphertext}, ${profile.displayName ?? null})
        ON CONFLICT (uid) DO NOTHING
        RETURNING uid
    `);
    return rows.length > 0;
}

/**
 * Find the user keyed to a phone number (E.164), creating one if absent, and
 * return their uid.
 *
 * **This is what makes a voicemail a real reply from a real person.** A caller
 * who leaves a voicemail has no session and never will — but they have a phone
 * number, and this resolves that number to the same uid the web OTP gate would
 * mint for it. Leave a voicemail today and reply through the embed tomorrow, and
 * both land under one identity, in one People row. Telephony and `auth-otp.ts`
 * both come through here; if you are about to add a third provisioning path for
 * phone numbers, add it here instead.
 *
 * The one-number-one-identity property is `users_phone_hash_key`, the
 * partial unique index on the blind index (`0015`). The loser of a create race gets a unique
 * violation and re-reads, because it wants the winner's uid, which is by
 * definition the right answer.
 *
 * Only "no row" may mean "create one" — treating any failure as absence turns a
 * transient error into a duplicate account, which is the bug the phone-OTP route
 * shipped with until 2026-08-06. That is structural here: a failed `SELECT`
 * throws rather than returning no rows.
 */
export async function findOrCreateAuthUserByPhone(
    phoneNumber: string,
): Promise<{ uid: string; created: boolean }> {
    const sql = getSql();
    const phoneHash = await blindIndex('users.phone', phoneNumber);

    const existing = parseRows(UidRowSchema, await sql`
        SELECT uid FROM users WHERE phone_hash = ${phoneHash}
    `);
    if (existing[0]) return { uid: existing[0].uid, created: false };

    const uid = newUid();
    const phone = await sealPii('users.phone', uid, phoneNumber);
    try {
        await sql`
            INSERT INTO users (uid, phone_hash, phone_ciphertext)
            VALUES (${uid}, ${phone.hash}, ${phone.ciphertext})
        `;
        return { uid, created: true };
    } catch (err) {
        if (!isUniqueViolation(err, 'users_phone_hash_key')) throw err;
        const winner = parseRows(UidRowSchema, await sql`
            SELECT uid FROM users WHERE phone_hash = ${phoneHash}
        `);
        if (!winner[0]) throw err;
        // Lost the race, so somebody else created it — `created: false` is
        // correct for the caller's question ("is this the first time we have
        // seen this number?"), which is about the number and not about who won.
        return { uid: winner[0].uid, created: false };
    }
}

/**
 * Bind `phoneNumber` to an EXISTING account.
 *
 * The counterpart to `findOrCreateAuthUserByPhone`, and the difference is the
 * whole point: that one asks "who owns this number?" and mints an identity if
 * nobody does. This says "this number belongs to *this* uid" — the caller
 * already has a session and is adding a number to it.
 *
 * Mixing the two is how you silently fork an account in half, so the conflict is
 * checked rather than resolved. Merging two identities is a real operation with
 * real consequences (whose replies, whose voicemails, whose handle) and is not
 * something to do as a side effect of a settings form.
 *
 * Returns a discriminated result rather than throwing, because "somebody else
 * already has this number" is an expected outcome the route answers with a 409.
 * Two ways to reach it — the read finds the number on a different uid, or the
 * read finds nothing and another request claims it before this write lands —
 * and both mean the same thing to the caller, so they collapse to one reason.
 * A number the caller already holds is a no-op success: a double-submit must not
 * error.
 */
export async function bindPhoneToAuthUser(
    uid: string,
    phoneNumber: string,
): Promise<{ ok: true } | { ok: false; reason: 'in-use' }> {
    const sql = getSql();
    const phone = await sealPii('users.phone', uid, phoneNumber);

    const existing = parseRows(UidRowSchema, await sql`
        SELECT uid FROM users WHERE phone_hash = ${phone.hash}
    `);
    if (existing[0]) {
        return existing[0].uid === uid ? { ok: true } : { ok: false, reason: 'in-use' };
    }

    try {
        const updated = parseRows(UidRowSchema, await sql`
            UPDATE users
                SET phone_hash = ${phone.hash}, phone_ciphertext = ${phone.ciphertext}, updated_at = now()
            WHERE uid = ${uid}
            RETURNING uid
        `);
        // No row means no such account. The route treats a throw as a 500,
        // which is the right answer for a session whose uid has no record.
        if (updated.length === 0) throw new Error(`No users row for uid ${uid}`);
        return { ok: true };
    } catch (err) {
        if (isUniqueViolation(err, 'users_phone_hash_key')) return { ok: false, reason: 'in-use' };
        throw err;
    }
}

/**
 * Unbind whatever phone number `uid` currently holds.
 *
 * The inverse of `bindPhoneToAuthUser`, and deliberately NOT the inverse of
 * `findOrCreateAuthUserByPhone`: this clears a column, it never deletes an
 * account. An account whose only credential was the number would be stranded by
 * that, which is why the route above this refuses to unbind unless the caller
 * still has a Bluesky DID to sign in with.
 *
 * Returns whether a number was actually cleared, so the route can answer a
 * second click idempotently rather than reporting a change it did not make.
 * `WHERE phone_hash IS NOT NULL` is what makes that distinction real —
 * without it the UPDATE matches the row either way and always claims success.
 */
export async function unbindPhoneFromAuthUser(uid: string): Promise<{ cleared: boolean }> {
    const cleared = parseRows(UidRowSchema, await getSql()`
        UPDATE users SET phone_hash = NULL, phone_ciphertext = NULL, updated_at = now()
        WHERE uid = ${uid} AND phone_hash IS NOT NULL
        RETURNING uid
    `);
    return { cleared: cleared.length > 0 };
}

/**
 * Whether `uid` still has a Bluesky DID on file — the credential the inbox
 * actually signs in with (login is Bluesky-only, PR #642).
 *
 * Read by the phone-unbind route as its "will this strand them?" check. It is a
 * separate read rather than a join inside the UPDATE so the route can answer
 * 409 with a reason instead of silently doing nothing.
 */
export async function authUserHasBlueskyIdentity(uid: string): Promise<boolean> {
    const rows: unknown[] = await getSql()`
        SELECT 1 FROM users WHERE uid = ${uid} AND bluesky_did IS NOT NULL
    `;
    return rows.length > 0;
}

/**
 * Whether an operator has disabled this account from the console.
 *
 * Read by `issueSession` before every mint and by `requireAuth` for responder
 * sessions — see `setUserDisabled` in `user-identity-write.ts` for what
 * disabling covers and what it does not. A uid with no row is not disabled:
 * the callers that care about existence check it themselves.
 */
export async function isUserDisabled(uid: string): Promise<boolean> {
    const rows: unknown[] = await getSql()`
        SELECT 1 FROM users WHERE uid = ${uid} AND status = 'disabled'
    `;
    return rows.length > 0;
}


/**
 * Why this account may not sign in, if it may not: an operator disabled it, or
 * its owner deactivated it. `null` for a live account, and for a uid with no
 * row (the callers that care about existence check it themselves).
 *
 * Read by `issueSession` before every mint. Deactivation refuses sign-in as
 * well as disabling does (`specs/drafts/partner-readiness.md` § 0.4): a
 * deactivated account keeps its row, its phone number and its linked DID, so
 * without this check signing in again found the old uid and minted it a fresh
 * session. Kept separate from {@link isUserDisabled}, which the responder
 * middleware and the API-key exchange still read on their own.
 */
const AccountBlockRowSchema = z.object({ status: z.enum(['disabled', 'deactivated']) });

export async function getAccountBlock(uid: string): Promise<'disabled' | 'deactivated' | null> {
    const rows = parseRows(AccountBlockRowSchema, await getSql()`
        SELECT status FROM users
        WHERE uid = ${uid} AND status IN ('disabled', 'deactivated')
    `);
    return rows[0]?.status ?? null;
}

/**
 * Invalidate every live session for a uid.
 *
 * Sessions are Ed25519 JWTs verified against our own JWKS, and their refresh
 * families live in `refresh_tokens`, so revoking means deleting those rows. An
 * access token already in hand lives out its short lifetime.
 *
 * Deleting rather than marking spent: `revokeRefreshFamily` deletes too, and for
 * the same reason. A consumed row is kept as *evidence* for reuse detection, but
 * a revoked one is not evidence of anything — nobody is entitled to present it,
 * so there is no case to distinguish.
 */
export async function revokeUserSessions(uid: string): Promise<void> {
    await getSql()`DELETE FROM refresh_tokens WHERE uid = ${uid}`;
    // Personal API keys are long-lived credentials too, so they end with the
    // sessions. Revoked rather than deleted, so the settings list still shows
    // them, marked revoked, if the account is re-enabled. An api token already
    // minted from one lives out its 15 minutes, the same window a creator
    // access token has.
    await getSql()`UPDATE api_keys SET revoked_at = now() WHERE uid = ${uid} AND revoked_at IS NULL`;
}

/**
 * Delete a user record. Used to roll back a half-provisioned signup; callers
 * treat failure as non-fatal and log it.
 *
 * `0005_wave4_foreign_keys.sql` makes this cascade through every table that
 * references `users(uid)` — including `refresh_tokens`, so a deleted user cannot
 * leave a redeemable family behind. `handles` is the one thing it does NOT
 * reach, because that table holds org reservations under a `'system'` sentinel
 * and so has no foreign key; `purgeOrphanedUser` releases the handle explicitly,
 * and the signin rollback calls both.
 */
export async function deleteAuthUser(uid: string): Promise<void> {
    await getSql()`DELETE FROM users WHERE uid = ${uid}`;
}
