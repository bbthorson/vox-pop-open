import { createHash, randomBytes } from 'node:crypto';
import {
    REFRESH_GRACE_WINDOW_SECONDS,
    REFRESH_TOKEN_PREFIX,
    refreshTtlSecondsFor,
    type SessionAudience,
    type SessionClient,
} from '@vox-pop/shared';
import { z } from 'zod';
import { getPool, getSql } from '../../../lib/neon.js';
import { parseRows, sqlDate } from '../../../lib/sql-rows.js';
import { logger } from '../../../lib/logger.js';

/**
 * Refresh tokens for apps/web creator sessions — Postgres `refresh_tokens`.
 * The Postgres half of `adapters/outbound/firebase/refresh-tokens.ts`.
 *
 * Every argument in that module's header still applies and is not repeated
 * here: why a second credential exists at all, why rotation without reuse
 * detection is barely better than no rotation, why the key is the digest and
 * never the token, why consumed rows are kept as the evidence reuse detection
 * runs on, and why `audience` and `ttlSeconds` are stored rather than re-derived
 * from whatever the rotating client claims to be.
 *
 * What follows is only what changes by moving stores.
 *
 * ## This is the one adapter that needs `getPool()`
 *
 * Everything in Waves 1 and 2 used `getSql()` — HTTP, one request per statement.
 * `rotateRefreshToken` cannot: it reads a row, *decides* from its contents, and
 * then writes two rows, and the decision has to be made with the row locked.
 * That is an interactive transaction, which is exactly the case
 * `specs/future/cloudflare-migration.md` names `getPool()` for.
 *
 * **A single-statement CTE was considered and rejected.** It is expressible —
 * `SELECT … FOR UPDATE` in one CTE, the `UPDATE` and the successor `INSERT` in
 * others — but every CTE in one statement sees the *same snapshot*, so the
 * data-modifying arms would not observe the lock the reading arm took. Under
 * concurrency that is silently wrong in precisely the case this code exists to
 * catch. Rotation is the wrong place to be clever.
 *
 * ## `SELECT … FOR UPDATE` is stronger than what Firestore gave us
 *
 * The Firestore transaction was optimistic: it read, and retried if something
 * else had written. This takes a row lock, so a concurrent redemption *waits*
 * rather than racing and retrying. The observable behaviour is the same and the
 * failure mode is better — no retry storm on a hot family.
 */

const GRACE_MS = REFRESH_GRACE_WINDOW_SECONDS * 1000;

function ttlSecondsForNewFamily(audience: SessionAudience, client: SessionClient): number {
    const ttl = refreshTtlSecondsFor(audience, client);
    if (ttl === null) {
        throw new Error(`Audience "${audience}" has no refresh tier — nothing to store`);
    }
    return ttl;
}

/**
 * Read a stored audience back, or `null` if the row does not carry a valid one.
 *
 * Kept even though the column is `NOT NULL`. The constraint stops a *null*, not
 * a string outside the enum — a future build writing a third audience would
 * store it happily, and defaulting a privilege level is a bad habit to build
 * even when the default is the safe one. `null` sends the holder to `/login`,
 * which is the right answer for a record this build does not understand.
 */
function readAudience(value: unknown): SessionAudience | null {
    if (value === 'creator' || value === 'responder') return value;
    return null;
}

/** Same posture as `readAudience`: a nonsensical stored lifetime is not guessed at. */
function readTtlSeconds(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

/** True when `token` has this module's shape. Cheap; no I/O. */
export function isRefreshToken(token: string): boolean {
    return token.startsWith(REFRESH_TOKEN_PREFIX);
}

function hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
}

/** 32 random bytes — 256 bits, so neither the token nor its digest is enumerable. */
function generateToken(): string {
    return `${REFRESH_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
}

export interface IssuedRefreshToken {
    token: string;
    expiresAt: Date;
    familyId: string;
    /** The audience this family mints access tokens for. */
    audience: SessionAudience;
}

export type RotateResult =
    | { ok: true; uid: string; audience: SessionAudience; next: IssuedRefreshToken }
    /**
     * `unknown` — never issued, or already swept. `expired` — past its TTL.
     * `reused` — presented after being spent, outside the grace window; the
     * family has been revoked. All three mean "send the user to /login", kept
     * distinct because only `reused` is a security event worth alerting on.
     */
    | { ok: false; reason: 'unknown' | 'expired' | 'reused' };

/**
 * The row shape every read here selects. `audience` and `ttl_seconds` stay
 * `unknown` on purpose: `readAudience` / `readTtlSeconds` turn a nonsensical
 * stored value into "unknown token" rather than a thrown parse error.
 */
const TokenRowSchema = z.object({
    uid: z.string(),
    family_id: z.string(),
    audience: z.unknown(),
    ttl_seconds: z.unknown(),
    expires_at: sqlDate,
    consumed_at: sqlDate.nullable(),
});

/** Start a new refresh family — a login. */
export async function createRefreshToken(
    uid: string,
    audience: SessionAudience,
    client: SessionClient = 'browser',
): Promise<IssuedRefreshToken> {
    const token = generateToken();
    const ttlSeconds = ttlSecondsForNewFamily(audience, client);
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
    const family = randomBytes(16).toString('hex');

    await getSql()`
        INSERT INTO refresh_tokens
            (token_hash, uid, family_id, audience, ttl_seconds, expires_at, consumed_at)
        VALUES (
            ${hashToken(token)}, ${uid}, ${family}, ${audience}, ${ttlSeconds}, ${expiresAt}, NULL
        )
    `;

    return { token, expiresAt, familyId: family, audience };
}

/**
 * Spend `token` and return its successor.
 *
 * The grace window is unchanged and still load-bearing: a token consumed less
 * than {@link REFRESH_GRACE_WINDOW_SECONDS} ago mints another sibling rather
 * than tripping reuse detection, because honest clients race — a prefetch
 * alongside its own navigation, a double-click, a retry landing after a slow
 * response already committed. Without it those log the user out, which is the
 * self-inflicted denial of service that pushes teams to abandon rotation.
 *
 * `consumed_at` is stamped **only on the first redemption** (`IS NULL` guard on
 * the UPDATE), so the window is measured from that first spend and a stream of
 * racing retries cannot walk it forward indefinitely.
 */
export async function rotateRefreshToken(token: string): Promise<RotateResult> {
    if (!isRefreshToken(token)) return { ok: false, reason: 'unknown' };

    // Mirrors the Firestore version's shape: the transaction returns either a
    // final answer or a signal to burn a family, and the burn happens outside.
    const outcome = await runRotation(hashToken(token));

    if ('compromisedFamily' in outcome) {
        logger.warn(
            { familyId: outcome.compromisedFamily },
            '[auth] refresh-token reuse detected — revoking the whole family',
        );
        await revokeRefreshFamily(outcome.compromisedFamily);
        return { ok: false, reason: 'reused' };
    }

    return outcome;
}

async function runRotation(
    tokenHash: string,
): Promise<RotateResult | { compromisedFamily: string }> {
    const client = await getPool().connect();

    try {
        await client.query('BEGIN');

        const { rows } = await client.query(
            `SELECT uid, family_id, audience, ttl_seconds, expires_at, consumed_at
             FROM refresh_tokens
             WHERE token_hash = $1
             FOR UPDATE`,
            [tokenHash],
        );
        const [row] = parseRows(TokenRowSchema, rows);

        if (!row) {
            await client.query('COMMIT');
            return { ok: false, reason: 'unknown' };
        }

        const audience = readAudience(row.audience);
        const ttlSeconds = readTtlSeconds(row.ttl_seconds);
        if (!audience || ttlSeconds === null) {
            await client.query('COMMIT');
            return { ok: false, reason: 'unknown' };
        }

        const now = Date.now();
        if (row.expires_at.getTime() <= now) {
            await client.query('COMMIT');
            return { ok: false, reason: 'expired' };
        }

        const consumedAtMs = row.consumed_at ? row.consumed_at.getTime() : null;
        if (consumedAtMs !== null && now - consumedAtMs > GRACE_MS) {
            // Outside the grace window: replay. The family dies — but not from
            // in here. The decision is already final, and holding this row's
            // lock across a family-wide DELETE would block every concurrent
            // redemption in that family behind it.
            await client.query('COMMIT');
            return { compromisedFamily: row.family_id };
        }

        if (consumedAtMs === null) {
            await client.query(
                `UPDATE refresh_tokens SET consumed_at = now()
                 WHERE token_hash = $1 AND consumed_at IS NULL`,
                [tokenHash],
            );
        }

        const nextToken = generateToken();
        // The successor inherits the family's audience AND its lifetime — never
        // a default, never anything the caller supplied. Inheriting the TTL is
        // what keeps a native family sliding by 30 days per use rather than
        // collapsing to the browser's 5 at its first renewal.
        const nextExpiresAt = new Date(now + ttlSeconds * 1000);
        await client.query(
            `INSERT INTO refresh_tokens
                 (token_hash, uid, family_id, audience, ttl_seconds, expires_at, consumed_at)
             VALUES ($1, $2, $3, $4, $5, $6, NULL)`,
            [hashToken(nextToken), row.uid, row.family_id, audience, ttlSeconds, nextExpiresAt],
        );

        await client.query('COMMIT');

        return {
            ok: true,
            uid: row.uid,
            audience,
            next: {
                token: nextToken,
                expiresAt: nextExpiresAt,
                familyId: row.family_id,
                audience,
            },
        };
    } catch (err) {
        // ROLLBACK is best-effort: if the connection itself is what failed,
        // this throws too, and the original error is the one worth surfacing.
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        // Always. A leaked client silently drains the pool, and the symptom is
        // a later, unrelated request hanging on `connect()`.
        client.release();
    }
}

/**
 * Delete every token in a family — sign-out, or reuse detection.
 *
 * One statement. Firestore needed a `where` query feeding 400-document batched
 * deletes, because a family accumulates a row per rotation — roughly one per 15
 * minutes of active use — and Firestore caps a batch at 500 writes. The chunking
 * was pure store mechanics and it disappears.
 */
export async function revokeRefreshFamily(familyId: string): Promise<void> {
    await getSql()`DELETE FROM refresh_tokens WHERE family_id = ${familyId}`;
}

/**
 * Sign-out: revoke the family the presented token belongs to.
 *
 * Deliberately the whole family, not just this token — revoking one link in a
 * rotation chain leaves its already-issued successor live, so "sign out" would
 * not end the session. This is the only server-side revocation in the system;
 * the access token is a JWT verified offline, so what ends a session is killing
 * the family that keeps minting them.
 *
 * One statement here too, where Firestore needed a read to find the family and
 * then the delete. Idempotent and silent on an unknown token: sign-out must
 * never fail in a way that strands a user signed in.
 */
export async function revokeRefreshTokenFamily(token: string): Promise<void> {
    if (!isRefreshToken(token)) return;

    await getSql()`
        DELETE FROM refresh_tokens
        WHERE family_id = (SELECT family_id FROM refresh_tokens WHERE token_hash = ${hashToken(token)})
    `;
}

/**
 * Delete every expired row. Garbage collection, never correctness.
 *
 * `rotateRefreshToken` re-checks `expires_at` on every read, so a sweep that is
 * late, failing, or never scheduled cannot extend a token's life — it can only
 * let the table grow. That ordering is deliberate and must survive any future
 * change here: correctness on read, housekeeping on a schedule.
 *
 * Called by `lib/ttl-sweep.ts`.
 */
export async function deleteExpiredRefreshTokens(): Promise<number> {
    const rows: unknown[] = await getSql()`
        DELETE FROM refresh_tokens WHERE expires_at < now() RETURNING 1
    `;
    return rows.length;
}
