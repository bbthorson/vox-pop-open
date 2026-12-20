import { z } from 'zod';
import { ConflictError, NotFoundError } from 'shared/errors';
import { getPool, getSql } from '../../../lib/neon.js';
import { parseRows, UidRowSchema } from '../../../lib/sql-rows.js';
import { logger } from '../../../lib/logger.js';
import {
    bindPhoneToAuthUser,
    findOrCreateAuthUserByPhone,
    findOrCreateUnverifiedCallerByPhone,
    revokeUserSessions,
} from './user-auth.js';

/**
 * The identity write surface: the `users` / `handles` mutations behind the AT
 * Proto connect and login flows, the phone paths, the onboarding handle claim,
 * and account deactivation.
 *
 * ## Handle reservation is why this module needs `getPool()`
 *
 * `claimHandle` and `updateUserProfile` both perform a claim-and-release: take
 * the new handle, and give up the old one, atomically, or a rename either
 * abandons a name nobody can reclaim or claims one it does not hold. That takes
 * an interactive transaction, which makes this the second adapter after
 * `refresh-tokens.ts` to need a pooled client rather than `getSql()`.
 *
 * **A single-statement CTE is not a substitute**, and the reason is easy to get
 * wrong: all arms of a CTE share one snapshot, so a data-modifying arm does not
 * observe a lock taken by a reading arm. `SELECT … FOR UPDATE` in a `WITH`
 * clause locks the row, and the `INSERT` beside it still proceeds against the
 * pre-lock view. The serialization has to come from statements that run in
 * sequence inside a real transaction.
 *
 * ## Two different races, two different defenses, and both are needed
 *
 * This is the subtlety § 5 means when it defers collapsing `handles` into a
 * `UNIQUE` on `users.handle`.
 *
 *  - **The handle already exists** (a rename, a re-claim, a steal). `SELECT …
 *    FOR UPDATE` on the `handles` row serializes the contenders, and the loser
 *    sees the winner's `uid` and raises `ConflictError`.
 *  - **The handle does not exist yet** (two users claiming the same free name).
 *    `FOR UPDATE` locks nothing here — there is no row to lock — so both
 *    transactions see it free and both insert. The primary key is what decides,
 *    and the loser gets SQLSTATE 23505, which is mapped to the same
 *    `ConflictError`.
 *
 * Dropping either one leaves a real hole. The lock alone loses the insert race;
 * the constraint alone lets a rename release an old handle it then fails to
 * replace.
 *
 * ## The org-slug cross-check runs *inside* the transaction
 *
 * `GET /resolve/:handle` composes a user half and an org half, so a handle equal
 * to an existing org slug makes that lookup ambiguous. The check is a statement
 * in the claim transaction, so there is no window in which an org can claim the
 * slug between the check and the commit.
 */

/**
 * Minimal profile-write shape for the transactional update.
 *
 * The sign-in flow sets `handle` + `displayName` + `bluesky` in one shot so the
 * handle claim and the identity link commit atomically. `PATCH /users/me` sends
 * whatever subset of `UpdateProfileRequestSchema` the settings form changed.
 *
 * **This is the whole column vocabulary a profile update may touch**, and it is
 * enforced rather than described: a field added to the request schema is not
 * written until it is added here. An unmapped key is a compile error at the call
 * site and, failing that, silently ignored by `SETTERS` below rather than
 * written — which is the safe direction for a store with columns.
 */
export interface ProfileWriteDto {
    handle?: string;
    displayName?: string | null;
    bio?: string | null;
    avatarUrl?: string | null;
    website?: string | null;
    usageIntent?: string | null;
    links?: { label: string; url: string }[];
    showBlueskyPublicly?: boolean;
    /**
     * Linked AT Proto identity. Written in the same transaction as the handle
     * claim (see the signin flow) so a handle is never claimed without its
     * identity link. The standalone `setBlueskyIdentity` covers the connect
     * flow, where the user and handle already exist.
     *
     * `handle` is null when sign-in proved the DID but its handle did not
     * verify (common for `did:web` and misconfigured domains): the account is
     * still found by DID, and the next sign-in with a verified handle fills it
     * in (`refreshBlueskyHandle`).
     */
    bluesky?: { handle: string | null; did: string };
}

/** `pg` and PGlite both surface SQLSTATE on `.code`. */
const UNIQUE_VIOLATION = '23505';

function isUniqueViolation(err: unknown): boolean {
    return (
        typeof err === 'object' &&
        err !== null &&
        (err as { code?: string }).code === UNIQUE_VIOLATION
    );
}

/** Find a user's uid by their linked AT Proto DID, or null if none. */
export async function findUserByDid(did: string): Promise<string | null> {
    const rows = parseRows(UidRowSchema, await getSql()`
        SELECT uid FROM users WHERE bluesky_did = ${did}
    `);
    return rows[0]?.uid ?? null;
}

/**
 * The uids linked to any of these DIDs. Operators are named by DID
 * (`ADMIN_DIDS`), and push devices are registered by uid, so alerting the
 * operators goes through this. A DID nobody has signed in with yet is skipped.
 */
export async function findUidsByDids(dids: string[]): Promise<string[]> {
    if (dids.length === 0) return [];
    const rows = parseRows(UidRowSchema, await getSql()`
        SELECT uid FROM users WHERE bluesky_did = ANY(${dids}::text[])
    `);
    return rows.map((r) => r.uid);
}

/**
 * Create a minimal user row on first sight. Returns true if it created one,
 * false if it already existed.
 *
 * `handle: ''` is the unonboarded marker, not a null-in-disguise: the dashboard
 * layout redirects on `!profile.handle`, and the field has to exist for that to
 * mean "not onboarded yet" rather than "written by something that forgot it".
 *
 * `ON CONFLICT DO NOTHING RETURNING` rather than a read-then-insert closes the
 * TOCTOU race between two first sightings of the same user.
 */
export async function ensureUserStub(uid: string): Promise<boolean> {
    const rows = parseRows(UidRowSchema, await getSql()`
        INSERT INTO users (uid, handle) VALUES (${uid}, '')
        ON CONFLICT (uid) DO NOTHING
        RETURNING uid
    `);
    return rows.length > 0;
}

/**
 * Find (or mint) the Vox Pop identity behind a phone number, in E.164.
 *
 * The phone directory and the profile are one `users` row, so they cannot
 * disagree and there is nothing to reconcile: the delegation below is the
 * entire function. `findOrCreateAuthUserByPhone` carries the create race.
 */
export async function ensureUserForPhone(
    phoneNumber: string,
): Promise<{ uid: string; created: boolean }> {
    return findOrCreateAuthUserByPhone(phoneNumber);
}

/**
 * Find (or mint) the separate unverified caller row behind an inbound call's
 * unverified `From` number (`specs/future/atproto-first-replies.md` § 3.2).
 */
export async function ensureUnverifiedCallerForPhone(
    phoneNumber: string,
): Promise<{ uid: string; created: boolean }> {
    return findOrCreateUnverifiedCallerByPhone(phoneNumber);
}

/**
 * Bind `phoneNumber` (E.164) to an EXISTING account.
 *
 * One row, one write — which is in `user-auth.ts` with the conflict handling,
 * because "is this number already somebody else's" is the whole question and it
 * is answered by one unique index.
 */
export async function linkPhoneToUser(uid: string, phoneNumber: string): Promise<void> {
    const bound = await bindPhoneToAuthUser(uid, phoneNumber);
    if (!bound.ok) {
        throw new ConflictError('That phone number is already linked to a different account');
    }
}

/**
 * Delete the user row and any handle it claimed, for a signup that failed
 * partway through provisioning.
 *
 * Best-effort cleanup so the DID or phone number can be retried: callers log a
 * failure here and still report the original error, because a leftover orphan is
 * a smaller problem than masking why the signup broke.
 *
 * ## `WHERE uid = $1` on `handles`, not "the handle named on the user row"
 *
 * Releasing only the handle named on the user row would leave behind any row in
 * `handles` pointing at this uid under a different name — an orphaned
 * reservation nobody could ever claim. That state should not arise, because the
 * claim paths write both halves
 * transactionally, but "should not arise" is exactly what a cleanup function is
 * for. Releasing by owner cannot leave one behind.
 *
 * One statement rather than a transaction: two data-modifying CTE arms with no
 * dependency between them, which is the case where a CTE *is* the right tool —
 * unlike `claimHandle`, where the arms have to observe each other.
 */
export async function purgeOrphanedUser(uid: string): Promise<void> {
    await getSql()`
        WITH released AS (
            DELETE FROM handles WHERE uid = ${uid} RETURNING handle
        )
        DELETE FROM users WHERE uid = ${uid}
    `;
}

/**
 * Who owns `handle` right now, or null if nobody does.
 *
 * Reads the same row `claimHandle` writes, so availability and the claim can
 * never disagree about what "taken" means. An organization's slug reservation
 * answers `'system'` here — which the availability check reads as "taken, and
 * not by you", the correct answer. See `handles` in `0004`.
 */
export async function resolveHandleOwner(handle: string): Promise<string | null> {
    const rows = parseRows(UidRowSchema, await getSql()`
        SELECT uid FROM handles WHERE handle = ${handle}
    `);
    return rows[0]?.uid ?? null;
}

/**
 * Claim `handle` for `uid` — the write behind onboarding.
 *
 * Idempotent: re-claiming a handle the viewer already holds is a no-op success,
 * which matters because a UI that re-POSTs on focus must not 409 the user out of
 * their own name. Throws `ConflictError` when someone else holds it.
 *
 * Two things the port off core-api deliberately dropped, and they stay dropped:
 * the default-org auto-join (a write nobody reads), and the `domain` echo (the
 * one caller types the response as `{handle, domain}` and uses neither field).
 */
export async function claimHandle(uid: string, handle: string): Promise<void> {
    const client = await getPool().connect();
    try {
        await client.query('BEGIN');

        // Inside the transaction now — see the module header. An org slug and a
        // user handle contend for one namespace because `GET /resolve/:handle`
        // composes both.
        const org = await client.query('SELECT 1 FROM organizations WHERE slug = $1 LIMIT 1', [
            handle,
        ]);
        if (org.rows.length > 0) throw new ConflictError('Handle is already taken');

        // Lock the target reservation if it exists, and the claimant's own row,
        // so two concurrent claims by the same user serialize.
        const held = await client.query(
            'SELECT uid FROM handles WHERE handle = $1 FOR UPDATE',
            [handle],
        );
        const current = await client.query(
            'SELECT handle FROM users WHERE uid = $1 FOR UPDATE',
            [uid],
        );
        const oldHandle = parseRows(z.object({ handle: z.string().nullable().optional() }), current.rows)[0]?.handle ?? undefined;

        if (held.rows.length > 0) {
            if (held.rows[0]!.uid !== uid) throw new ConflictError('Handle is already taken');
            // Already ours — leave the row alone so `created_at` survives.
        } else {
            // The insert race the lock above cannot cover: nothing was there to
            // lock, so a competitor may be inserting the same key right now. The
            // primary key decides, and 23505 is that decision arriving.
            await client.query(
                'INSERT INTO handles (handle, uid) VALUES ($1, $2)',
                [handle, uid],
            );
        }

        // Rename: release the old handle so it can be reclaimed. Skipped on a
        // first claim (no prior handle, or the unonboarded '') and on a no-op
        // re-affirm.
        if (oldHandle && oldHandle !== handle) {
            await client.query('DELETE FROM handles WHERE handle = $1', [oldHandle]);
        }

        await client.query(
            'UPDATE users SET handle = $2, updated_at = now() WHERE uid = $1',
            [uid, handle],
        );

        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        if (isUniqueViolation(err)) throw new ConflictError('Handle is already taken');
        throw err;
    } finally {
        // Always. A leaked client silently drains the pool, and the symptom is a
        // later, unrelated request hanging on `connect()`.
        client.release();
    }
}

/**
 * Soft-delete: deactivate the account, release the handle, and invalidate every
 * session.
 *
 * Content (posts, replies, People rows) is deliberately left intact — this is
 * "deactivate", not "erase", and a hard delete of an author would leave dangling
 * references in Antiphony, which has no idea Vox Pop users exist.
 *
 * The row update and the handle release share a transaction so we cannot land in
 * the state where the user is deactivated but still holds their name. Revocation
 * runs after: it is idempotent, and a failure there leaves a deactivated user
 * with a session that expires on its own — strictly better than rolling back the
 * deactivation.
 *
 * ## Why the revoke runs even when the update matched nothing
 *
 * The auth record and the profile are one row, so a missing row should not
 * occur. If it does, throwing would 500 the one request whose whole point is to
 * let someone leave, *and* leave their refresh tokens live, since the revoke
 * would never run. So a missing row logs and still revokes rather than throwing.
 *
 * ## `handle` is blanked, not just released
 *
 * Releasing the `handles` row alone would leave `users.handle` pointing at a
 * name somebody else could now claim. Nothing would read it — every path that
 * could is filtered on `status <> 'deactivated'` — but blanking it makes the two
 * tables agree about who holds what, and `''` is already the "holds no handle"
 * marker `ensureUserStub` writes, so this introduces no new state.
 */
export async function deactivateUser(uid: string): Promise<void> {
    const deactivated = parseRows(UidRowSchema, await getSql()`
        WITH released AS (
            DELETE FROM handles WHERE uid = ${uid} RETURNING handle
        )
        UPDATE users
            SET status         = 'deactivated',
                deactivated_at = now(),
                handle         = '',
                updated_at     = now()
        WHERE uid = ${uid}
        RETURNING uid
    `);

    if (deactivated.length === 0) {
        logger.warn({ uid }, '[pg/user-identity-write] deactivate: no users row; revoking anyway');
    }

    await revokeUserSessions(uid);
}

/**
 * Disable or re-enable an account from the operator console
 * (`specs/admin-dashboard.md` § 6.2). Returns false when nothing changed: no
 * such uid, a deactivated account, or one already in the requested state.
 *
 * ## What "disabled" is
 *
 * Sessions are our own Ed25519 JWTs, verified offline, so there is no identity
 * provider flag to flip. The block has two halves:
 *
 *   1. **No new sessions.** `issueSession` refuses a disabled uid, which closes
 *      every door at once: Bluesky, phone OTP and the mobile handoff all mint
 *      through it.
 *   2. **No renewals.** Disabling deletes the account's refresh families, so an
 *      open browser or app is signed out at its next renewal.
 *
 * What is left is the access token already in hand. A creator's lives at most
 * 15 minutes. A responder's lives 12 hours with no renewal to cut, so
 * `requireAuth` checks this flag for responder sessions on each request.
 *
 * ## What it deliberately does not touch
 *
 * Profile, handle and content stay exactly as they were. This is the
 * reversible block, not `deactivateUser`: nothing is released, so re-enabling
 * restores the account whole. Hiding content is a separate console action.
 *
 * A deactivated account is left alone. Flipping it to `disabled` and back
 * would resurrect it as `active` with its handle already released.
 */
export async function setUserDisabled(uid: string, disabled: boolean): Promise<boolean> {
    const next = disabled ? 'disabled' : 'active';
    const current = disabled ? 'active' : 'disabled';
    const rows = parseRows(UidRowSchema, await getSql()`
        UPDATE users
            SET status     = ${next},
                updated_at = now()
        WHERE uid = ${uid} AND status = ${current}
        RETURNING uid
    `);

    // Revoke even when the row was already disabled: a repeat disable is how an
    // operator asks for "and sign them out again", and deleting nothing costs
    // nothing.
    if (disabled) await revokeUserSessions(uid);
    return rows.length > 0;
}

/**
 * Set a user's paid tier, recording **how** it was set.
 *
 * The only writer of `users.tier` in the tree. Until it landed nothing wrote the
 * field at all, which meant every gate in `docs/features.yaml` was closed for
 * every account and call forwarding was live-but-unreachable.
 *
 * Writes the whole provenance cluster together, because a `tier` without a
 * `tierSource` is exactly the state the schema's docblock warns about: a
 * mistaken grant becomes indistinguishable from a paid subscription, and
 * reconciling against billing turns into guesswork. `grantedBy` is only
 * meaningful for a `manual_grant`, so it is cleared rather than left stale — a
 * `stripe`-sourced tier attributed to an admin uid would misreport who is
 * responsible for the entitlement. There is deliberately no expiry; a downgrade
 * flips `tier` back to `'free'` through this same function.
 *
 * ## Strict: a missing row throws
 *
 * The auth record and the profile are one row, so a uid that matches nothing
 * is a uid that does not exist. For `scripts/grant-tier.mjs`, told plainly, that
 * is the most useful thing this function can say.
 */
export async function setUserTier(
    uid: string,
    tier: 'free' | 'creator_pro',
    source: 'manual_grant' | 'stripe',
    grantedBy?: string,
): Promise<void> {
    const rows = parseRows(UidRowSchema, await getSql()`
        UPDATE users
            SET tier            = ${tier},
                tier_source     = ${source},
                tier_granted_at = now(),
                tier_granted_by = ${grantedBy ?? null},
                updated_at      = now()
        WHERE uid = ${uid}
        RETURNING uid
    `);
    if (rows.length === 0) throw new Error(`No users row for uid ${uid}`);
}

/**
 * Unlink the AT Proto identity from a profile (the Settings "disconnect"
 * button).
 *
 * Nulls both columns rather than one. `findUserByDid` matches on `bluesky_did`,
 * and the row mapper emits `bluesky` only when both halves are present, so a
 * disconnected account looks like one that never connected.
 *
 * Does not touch the PDS-side OAuth session; that is the PDS's to revoke.
 */
export async function removeBlueskyIdentity(uid: string): Promise<void> {
    await getSql()`
        UPDATE users
            SET bluesky_handle = NULL, bluesky_did = NULL, updated_at = now()
        WHERE uid = ${uid}
    `;
}

/**
 * Write the AT Protocol identity onto a user's profile.
 *
 * Throws when the row is missing: this fires only for an already-provisioned
 * user, so a missing row is a genuine error the route surfaces as 404.
 *
 * Throws `ConflictError` when the DID already belongs to a different account.
 * `users_bluesky_did_key` (migration 0004) is what makes `findUserByDid` a
 * lookup rather than a guess, so the constraint is doing its job — but it was
 * reaching the connect route as an unhandled 23505 and coming out as a 500.
 * The state is ordinary, not exceptional: one person with two Vox Pop accounts
 * connecting the same Bluesky handle to both, which is a 409 and a sentence on
 * the settings page.
 */
export async function setBlueskyIdentity(
    uid: string,
    identity: { handle: string; did: string },
): Promise<void> {
    let rows: { uid: string }[];
    try {
        rows = parseRows(UidRowSchema, await getSql()`
            UPDATE users
                SET bluesky_handle = ${identity.handle},
                    bluesky_did    = ${identity.did},
                    updated_at     = now()
            WHERE uid = ${uid}
            RETURNING uid
        `);
    } catch (err) {
        if (isUniqueViolation(err)) {
            throw new ConflictError(
                'That Bluesky account is already linked to a different Vox Pop account',
            );
        }
        throw err;
    }
    if (rows.length === 0) throw new NotFoundError(`No users row for uid ${uid}`);
}

/**
 * Bring a returning user's stored atproto handle up to date.
 *
 * The DID is the identity; the handle is only how it is displayed, and a person
 * can change it at any time. Sign-in hands us a freshly verified handle each
 * time, so this is where the stored one catches up: without it a profile kept
 * linking to `@old.handle` forever after a change.
 *
 * Matches on the DID as well as the uid, so it can never attach a handle to an
 * account linked to a different identity, and writes only when the handle
 * actually changed, so an ordinary sign-in does not bump `updated_at`.
 * Answers whether it wrote.
 *
 * The handle being replaced is kept in `atproto_handle_aliases` (migration
 * 0029): it was the user's public URL, and links to it are out in the world.
 * Whoever holds that handle next still wins the lookup — an alias is read only
 * after current handles (`getUserProfileByHandle`). A user going back to an
 * old handle takes its alias row away, since it is current again.
 */
export async function refreshBlueskyHandle(
    uid: string,
    identity: { handle: string; did: string },
): Promise<boolean> {
    const rows = parseRows(
        z.object({ uid: z.string(), old_handle: z.string().nullable() }),
        await getSql()`
            WITH prior AS (
                SELECT uid, bluesky_handle FROM users
                WHERE uid = ${uid}
                  AND bluesky_did = ${identity.did}
                  AND bluesky_handle IS DISTINCT FROM ${identity.handle}
                FOR UPDATE
            )
            UPDATE users
                SET bluesky_handle = ${identity.handle},
                    updated_at     = now()
            FROM prior
            WHERE users.uid = prior.uid
            RETURNING users.uid, prior.bluesky_handle AS old_handle
        `,
    );
    const changed = rows[0];
    if (!changed) return false;

    const sql = getSql();
    await sql`
        DELETE FROM atproto_handle_aliases
        WHERE handle = ${identity.handle.toLowerCase()} AND uid = ${uid}
    `;
    if (changed.old_handle && changed.old_handle.toLowerCase() !== identity.handle.toLowerCase()) {
        await sql`
            INSERT INTO atproto_handle_aliases (handle, uid)
            VALUES (${changed.old_handle.toLowerCase()}, ${uid})
            ON CONFLICT (handle) DO UPDATE SET uid = EXCLUDED.uid, retired_at = now()
        `;
    }
    return true;
}

/**
 * Column assignments for each `ProfileWriteDto` key.
 *
 * A table rather than a chain of `if`s so that "which fields may a profile
 * update touch" has one answer in one place, and so that adding a field to
 * `UpdateProfileRequestSchema` without adding it here fails visibly (the value
 * is simply not written) rather than being written by accident.
 *
 * `handle` is absent on purpose — it is not a column assignment, it is a
 * reservation, and it is handled by the transaction below.
 */
const SETTERS: Record<string, string> = {
    displayName: 'display_name',
    bio: 'bio',
    avatarUrl: 'avatar_url',
    website: 'website',
    usageIntent: 'usage_intent',
    showBlueskyPublicly: 'show_bluesky_publicly',
};

/**
 * Atomically update a user profile. A handle change triggers an in-transaction
 * claim-and-release against `handles`; a collision throws `ConflictError`.
 *
 * The two races and both defenses are the module header's; this is the same
 * dance as `claimHandle` with a payload attached. It stays a second
 * implementation rather than calling that function because the whole point of
 * the sign-in path is that the handle claim and the identity link commit in
 * **one** transaction — `claimHandle` followed by an update is two, and a crash
 * between them leaves a user holding a name with no identity behind it.
 */
export async function updateUserProfile(uid: string, updates: ProfileWriteDto): Promise<void> {
    const client = await getPool().connect();
    try {
        await client.query('BEGIN');

        const current = await client.query(
            'SELECT handle FROM users WHERE uid = $1 FOR UPDATE',
            [uid],
        );
        const currentHandle = parseRows(z.object({ handle: z.string().nullable().optional() }), current.rows)[0]?.handle ?? undefined;

        if (updates.handle && updates.handle !== currentHandle) {
            const org = await client.query('SELECT 1 FROM organizations WHERE slug = $1 LIMIT 1', [
                updates.handle,
            ]);
            if (org.rows.length > 0) throw new ConflictError('Handle is already taken');

            const held = await client.query(
                'SELECT uid FROM handles WHERE handle = $1 FOR UPDATE',
                [updates.handle],
            );
            if (held.rows.length > 0) {
                if (held.rows[0]!.uid !== uid) throw new ConflictError('Handle is already taken');
            } else {
                await client.query('INSERT INTO handles (handle, uid) VALUES ($1, $2)', [
                    updates.handle,
                    uid,
                ]);
            }

            if (currentHandle) {
                await client.query('DELETE FROM handles WHERE handle = $1', [currentHandle]);
            }
        }

        // Built rather than written out, because the caller sends a partial and
        // a fixed statement would null every field it omitted. Column names come
        // from `SETTERS` and never from the caller, so the interpolation below
        // cannot carry input — the values are all parameters.
        const assignments: string[] = [];
        const values: unknown[] = [uid];
        for (const [key, column] of Object.entries(SETTERS)) {
            const value = (updates as Record<string, unknown>)[key];
            if (value === undefined) continue;
            values.push(value);
            assignments.push(`${column} = $${values.length}`);
        }
        if (updates.links !== undefined) {
            values.push(JSON.stringify(updates.links));
            assignments.push(`links = $${values.length}::jsonb`);
        }
        if (updates.bluesky !== undefined) {
            values.push(updates.bluesky.handle, updates.bluesky.did);
            assignments.push(
                `bluesky_handle = $${values.length - 1}`,
                `bluesky_did = $${values.length}`,
            );
        }
        if (updates.handle !== undefined) {
            values.push(updates.handle);
            assignments.push(`handle = $${values.length}`);
        }
        assignments.push('updated_at = now()');

        const updated = await client.query(
            `UPDATE users SET ${assignments.join(', ')} WHERE uid = $1 RETURNING uid`,
            values,
        );
        // No upsert: nothing reaches this without a row.
        // `PATCH /users/me` is behind `requireAuth`, and the sign-in path calls
        // `ensureUserStub` first. Throwing rolls back — which matters, because
        // the handle reservation above has already been written and would
        // otherwise be left pointing at a user who does not exist.
        if (updated.rows.length === 0) throw new Error(`No users row for uid ${uid}`);

        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        if (isUniqueViolation(err)) throw new ConflictError('Handle is already taken');
        throw err;
    } finally {
        client.release();
    }
}
