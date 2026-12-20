import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { getPool, getSql } from '../../../lib/neon.js';
import { parseRows, sqlDate } from '../../../lib/sql-rows.js';
import { logger } from '../../../lib/logger.js';

/**
 * The three AT Proto OAuth stores — the Postgres half of
 * `adapters/outbound/firebase/atproto-oauth-store.ts`.
 *
 * They live in one module for the same reason they did there: each is a tiny
 * key/value store with its own TTL rule, existing only to serve one flow, and
 * the TTL and verifier rules are inseparable from the stored shape.
 *
 * | Table | TTL | Key |
 * |---|---|---|
 * | `atproto_oauth_states` | 10 minutes | the OAuth state token |
 * | `atproto_handoff_codes` | 120 seconds, single-use | the one-time code |
 * | `atproto_responder_handoffs` | 120 seconds, single-use | the one-time code |
 *
 * ## Expiry is enforced on read, and the sweep is only housekeeping
 *
 * Unchanged from the Firestore version and load-bearing: every read below
 * re-checks the clock, so an expired row can never be *used* even if the sweep
 * is late, failing, or was never scheduled. `lib/ttl-sweep.ts` only stops the
 * tables growing.
 *
 * ## Fail closed
 *
 * A row whose timestamp is missing or unreadable is treated as expired, not as
 * fresh. In Postgres these columns are `NOT NULL`, so that is close to
 * unreachable — but the posture is kept rather than dropped, because the cost
 * is one branch and the failure it guards against is an OAuth state that never
 * expires.
 */

const STATE_TTL_MS = 10 * 60 * 1000;
/** Upper bound matching `@bbthorson/atproto-cf-auth`'s `OAUTH_SESSION_TTL_SECONDS` (180 days). */
export const MAX_OAUTH_STATE_TTL_SECONDS = 180 * 24 * 60 * 60;
const HANDOFF_TTL_MS = 120_000;

// ---------------------------------------------------------------------------
// OAuth state store — `atproto_oauth_states`.
// ---------------------------------------------------------------------------

/**
 * Distinguishes the three not-found reasons so the route can keep returning the
 * distinct messages it always has. All three are a 404 to the caller.
 */
export type OAuthStateLookup =
    | { status: 'found'; state: unknown }
    | { status: 'missing' }
    | { status: 'expired' }
    | { status: 'invalid' };

/**
 * Best-effort eviction of a row we have already decided is unusable.
 *
 * A transient database error here must not surface as a 500 for a read whose
 * answer is "not found" either way — same reasoning as the Firestore `evict`.
 */
async function evictState(key: string, context: string): Promise<void> {
    try {
        await getSql()`DELETE FROM atproto_oauth_states WHERE key = ${key}`;
    } catch (err) {
        logger.warn(
            { key, err: err instanceof Error ? err.message : String(err) },
            `${context} cleanup delete failed`,
        );
    }
}

/**
 * `state` is the OAuth library's opaque value. An unreadable `created_at`
 * becomes null rather than a throw, so the row is evicted as `invalid` below
 * instead of failing every sign-in that hits it.
 */
const StateRowSchema = z.object({
    state: z.unknown(),
    created_at: sqlDate.nullable().catch(null),
    expires_at: sqlDate.nullable().catch(null),
});

/** Fetch a state value, evicting and reporting it if expired or unusable. */
export async function readOAuthState(key: string): Promise<OAuthStateLookup> {
    const rows = parseRows(StateRowSchema, await getSql()`
        SELECT state, created_at, expires_at FROM atproto_oauth_states WHERE key = ${key}
    `);

    const row = rows[0];
    if (!row) return { status: 'missing' };

    const expiresAt = row.expires_at?.getTime() ?? null;
    if (expiresAt !== null) {
        if (Date.now() > expiresAt) {
            await evictState(key, 'atproto-state TTL');
            return { status: 'expired' };
        }
        return { status: 'found', state: row.state };
    }

    const createdAt = row.created_at?.getTime() ?? null;
    if (createdAt === null || Date.now() - createdAt > STATE_TTL_MS) {
        await evictState(key, 'atproto-state TTL');
        return { status: createdAt === null ? 'invalid' : 'expired' };
    }

    return { status: 'found', state: row.state };
}

/**
 * Store a state value, stamping `created_at` and `expires_at` for the TTL.
 *
 * The value is opaque: its shape is owned by `@bbthorson/atproto-cf-auth` and
 * may change with a library upgrade, so it round-trips through `jsonb`
 * untouched — the same contract `connector_configs.settings` has.
 *
 * An upsert, matching Firestore's `set()`. Re-issuing a state under an existing
 * key restarts its TTL, which is what a `set` did.
 *
 * `ttlSeconds` is passed by the OAuth library for kept extra-scope sessions
 * (e.g. Atmosphere posting, up to 180 days). When omitted, rows expire after
 * the default 10-minute window.
 */
export async function writeOAuthState(
    key: string,
    state: unknown,
    ttlSeconds?: number,
): Promise<void> {
    const effectiveTtl =
        ttlSeconds !== undefined
            ? Math.min(MAX_OAUTH_STATE_TTL_SECONDS, Math.max(1, Math.floor(ttlSeconds)))
            : STATE_TTL_MS / 1000;
    await getSql()`
        INSERT INTO atproto_oauth_states (key, state, created_at, expires_at)
        VALUES (
            ${key},
            ${JSON.stringify(state)}::jsonb,
            now(),
            now() + make_interval(secs => ${effectiveTtl})
        )
        ON CONFLICT (key) DO UPDATE
            SET state      = EXCLUDED.state,
                created_at = now(),
                expires_at = now() + make_interval(secs => ${effectiveTtl})
    `;
}

/** Remove a state row. Idempotent — a DELETE matching nothing is a no-op. */
export async function deleteOAuthState(key: string): Promise<void> {
    await getSql()`DELETE FROM atproto_oauth_states WHERE key = ${key}`;
}

/**
 * Atomically read and delete a state row, enforcing its TTL.
 * Used for single-use tickets (e.g. responder AT Protocol account linking).
 */
export async function consumeOAuthState(key: string): Promise<OAuthStateLookup> {
    const rows = parseRows(StateRowSchema, await getSql()`
        DELETE FROM atproto_oauth_states
        WHERE key = ${key}
        RETURNING state, created_at, expires_at
    `);
    const row = rows[0];
    if (!row) return { status: 'missing' };

    const expiresAt = row.expires_at?.getTime() ?? null;
    if (expiresAt !== null) {
        return Date.now() > expiresAt ? { status: 'expired' } : { status: 'found', state: row.state };
    }

    const createdAt = row.created_at?.getTime() ?? null;
    if (createdAt === null || Date.now() - createdAt > STATE_TTL_MS) {
        return { status: createdAt === null ? 'invalid' : 'expired' };
    }
    return { status: 'found', state: row.state };
}

/**
 * Remove any kept `@bbthorson/atproto-cf-auth` OAuth session for a DID.
 *
 * The library keeps extra-scope sessions under `oauth:${did}` (and temporary
 * identity-mode sign-ins under `oauth-signin:${did}`). Called when a user
 * disconnects their AT Proto identity or during account erasure.
 */
export async function deleteOAuthSessionForDid(did: string): Promise<void> {
    if (!did) return;
    await getSql()`
        DELETE FROM atproto_oauth_states
        WHERE key = ANY(${[`oauth:${did}`, `oauth-signin:${did}`]}::text[])
    `;
}

/** Housekeeping only. Called by `lib/ttl-sweep.ts`; see the module header. */
export async function deleteExpiredOAuthStates(): Promise<number> {
    const rows: unknown[] = await getSql()`
        DELETE FROM atproto_oauth_states
        WHERE COALESCE(expires_at, created_at + make_interval(secs => ${STATE_TTL_MS / 1000})) < now()
        RETURNING 1
    `;
    return rows.length;
}

// ---------------------------------------------------------------------------
// Mobile handoff store — `atproto_handoff_codes`.
// ---------------------------------------------------------------------------

export interface HandoffEntry {
    uid: string;
    accessToken: string;
    accessExpiresAt: string;
    refreshToken: string;
    refreshExpiresAt: string;
}

/**
 * Constant-time verifier comparison.
 *
 * `timingSafeEqual` throws on length mismatch, so compare lengths first — that
 * check is itself non-constant-time, which is fine: the verifier's length is
 * not the secret.
 */
function verifierMatches(stored: unknown, presented: string): boolean {
    if (typeof stored !== 'string') return false;
    const a = Buffer.from(stored, 'utf8');
    const b = Buffer.from(presented, 'utf8');
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
}

/** Park a session credential against a one-time code, stamping the TTL. */
export async function writeHandoffCode(
    code: string,
    entry: HandoffEntry & { verifier: string },
): Promise<void> {
    await getSql()`
        INSERT INTO atproto_handoff_codes
            (code, uid, verifier, access_token, access_expires_at,
             refresh_token, refresh_expires_at, created_at)
        VALUES (
            ${code}, ${entry.uid}, ${entry.verifier},
            ${entry.accessToken}, ${entry.accessExpiresAt},
            ${entry.refreshToken}, ${entry.refreshExpiresAt},
            now()
        )
        ON CONFLICT (code) DO UPDATE
            SET uid                = EXCLUDED.uid,
                verifier           = EXCLUDED.verifier,
                access_token       = EXCLUDED.access_token,
                access_expires_at  = EXCLUDED.access_expires_at,
                refresh_token      = EXCLUDED.refresh_token,
                refresh_expires_at = EXCLUDED.refresh_expires_at,
                created_at         = now()
    `;
}

/**
 * Redeem a code, returning the credential exactly once.
 *
 * Null covers missing, expired, already-consumed and wrong-verifier alike — the
 * route collapses them into one response so this cannot become an oracle
 * telling an attacker whether a stolen code is still live.
 *
 * ## Why this is a transaction and not `DELETE … RETURNING`
 *
 * § 5 predicts that "single-use; `DELETE … RETURNING` is a better fit than the
 * current read-then-delete", and for a plain single-use code it would be. It
 * does not survive this store's verifier rules:
 *
 *  - **The verifier must be compared in constant time.** Folding
 *    `AND verifier = $2` into the DELETE hands that comparison to Postgres,
 *    whose `text` equality is free to short-circuit on the first differing
 *    byte. The window is short and the entropy high, so a timing oracle is not
 *    a realistic attack — but the correct primitive costs one function and
 *    removes the question, which is exactly why the Firestore version reached
 *    for `timingSafeEqual`.
 *  - **A mismatched verifier must NOT delete the row.** That is the
 *    scheme-hijack case: some other app intercepted the deep link and is
 *    presenting the code without the secret. Burning the row would let it deny
 *    the legitimate app its sign-in; leaving it lets the real exchange still
 *    land inside the 120-second TTL. A DELETE that matched on the verifier
 *    would get this right by accident, but one that matched only on `code`
 *    would silently get it wrong.
 *
 * So: `SELECT … FOR UPDATE`, decide in JS, then DELETE. The row lock is what
 * keeps single-use true under concurrent redemptions, which is the property the
 * Firestore transaction existed for.
 */
const HandoffRowSchema = z.object({
    uid: z.string(),
    verifier: z.string(),
    access_token: z.string(),
    access_expires_at: z.string(),
    refresh_token: z.string(),
    refresh_expires_at: z.string(),
    // Unreadable reads as expired below, the same as a missing stamp.
    created_at: sqlDate.nullable().catch(null),
});

export async function consumeHandoffCode(
    code: string,
    verifier: string,
): Promise<HandoffEntry | null> {
    const client = await getPool().connect();

    try {
        await client.query('BEGIN');

        const { rows } = await client.query(
            `SELECT uid, verifier, access_token, access_expires_at,
                    refresh_token, refresh_expires_at, created_at
             FROM atproto_handoff_codes
             WHERE code = $1
             FOR UPDATE`,
            [code],
        );
        const [row] = parseRows(HandoffRowSchema, rows);

        if (!row) {
            await client.query('COMMIT');
            return null;
        }

        const createdAt = row.created_at?.getTime() ?? null;
        if (createdAt === null || Date.now() - createdAt > HANDOFF_TTL_MS) {
            await client.query('DELETE FROM atproto_handoff_codes WHERE code = $1', [code]);
            await client.query('COMMIT');
            return null;
        }

        if (!verifierMatches(row.verifier, verifier)) {
            // Deliberately NOT deleted — see the header.
            await client.query('COMMIT');
            logger.warn({ code }, '[atproto-handoff] verifier mismatch on consume');
            return null;
        }

        await client.query('DELETE FROM atproto_handoff_codes WHERE code = $1', [code]);
        await client.query('COMMIT');

        // All or nothing. A half-written row would hand the app a session it
        // cannot key its local state to, which fails later and less legibly
        // than failing here. The columns are `NOT NULL`, so this is defence in
        // depth rather than a live branch.
        const fields = [
            row.uid,
            row.access_token,
            row.access_expires_at,
            row.refresh_token,
            row.refresh_expires_at,
        ];
        if (!fields.every((f) => typeof f === 'string' && f)) return null;

        return {
            uid: row.uid,
            accessToken: row.access_token,
            accessExpiresAt: row.access_expires_at,
            refreshToken: row.refresh_token,
            refreshExpiresAt: row.refresh_expires_at,
        };
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }
}

/** Housekeeping only. Called by `lib/ttl-sweep.ts`. */
export async function deleteExpiredHandoffCodes(): Promise<number> {
    const rows: unknown[] = await getSql()`
        DELETE FROM atproto_handoff_codes
        WHERE created_at < now() - make_interval(secs => ${HANDOFF_TTL_MS / 1000})
        RETURNING 1
    `;
    return rows.length;
}

// ---------------------------------------------------------------------------
// Responder handoff store — `atproto_responder_handoffs`.
// ---------------------------------------------------------------------------
//
// A replier on apps/public signing in with AT Protocol (migration 0017 says why
// this is its own table). It parks a uid, not a credential: the BFF mints the
// responder session when the code is redeemed. The single-use, TTL and
// constant-time verifier rules are the mobile store's, for the same reasons.

/** Park a replier's uid against a one-time code, stamping the TTL. */
export async function writeResponderHandoff(
    code: string,
    entry: { uid: string; verifier: string },
): Promise<void> {
    await getSql()`
        INSERT INTO atproto_responder_handoffs (code, uid, verifier, created_at)
        VALUES (${code}, ${entry.uid}, ${entry.verifier}, now())
        ON CONFLICT (code) DO UPDATE
            SET uid        = EXCLUDED.uid,
                verifier   = EXCLUDED.verifier,
                created_at = now()
    `;
}

const ResponderHandoffRowSchema = z.object({
    uid: z.string(),
    verifier: z.string(),
    created_at: sqlDate.nullable().catch(null),
});

/**
 * Redeem a responder code for its uid, exactly once.
 *
 * Null for missing, expired, consumed and wrong-verifier alike, as
 * {@link consumeHandoffCode}; a wrong verifier leaves the row in place for the
 * browser that holds the right one.
 */
export async function consumeResponderHandoff(
    code: string,
    verifier: string,
): Promise<{ uid: string } | null> {
    const client = await getPool().connect();

    try {
        await client.query('BEGIN');

        const { rows } = await client.query(
            `SELECT uid, verifier, created_at
             FROM atproto_responder_handoffs
             WHERE code = $1
             FOR UPDATE`,
            [code],
        );
        const [row] = parseRows(ResponderHandoffRowSchema, rows);

        if (!row) {
            await client.query('COMMIT');
            return null;
        }

        const createdAt = row.created_at?.getTime() ?? null;
        if (createdAt === null || Date.now() - createdAt > HANDOFF_TTL_MS) {
            await client.query('DELETE FROM atproto_responder_handoffs WHERE code = $1', [code]);
            await client.query('COMMIT');
            return null;
        }

        if (!verifierMatches(row.verifier, verifier)) {
            await client.query('COMMIT');
            logger.warn({ code }, '[atproto-responder-handoff] verifier mismatch on consume');
            return null;
        }

        await client.query('DELETE FROM atproto_responder_handoffs WHERE code = $1', [code]);
        await client.query('COMMIT');
        return row.uid ? { uid: row.uid } : null;
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }
}

/** Housekeeping only. Called by `lib/ttl-sweep.ts`. */
export async function deleteExpiredResponderHandoffs(): Promise<number> {
    const rows: unknown[] = await getSql()`
        DELETE FROM atproto_responder_handoffs
        WHERE created_at < now() - make_interval(secs => ${HANDOFF_TTL_MS / 1000})
        RETURNING 1
    `;
    return rows.length;
}
