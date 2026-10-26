import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { API_KEY_PREFIX } from '@vox-pop/shared';
import { getSql } from '../../../lib/neon.js';
import { sqlNumber } from '../../../lib/sql-rows.js';

/**
 * Personal API keys — Postgres `api_keys` (see `migrations/0012_api_keys.sql`).
 *
 * A key is a long-lived secret a creator puts in a script. It is never accepted
 * as a bearer: `POST /api/v1/auth/token` redeems it for a short-lived
 * `api`-audience session JWT, and only routes that opt in accept that audience.
 * This module is the redeem side plus the create/list/revoke the settings page
 * needs.
 *
 * Storage follows `refresh-tokens.ts`: the row is keyed by the sha256 of the
 * key, so nothing stored can be replayed.
 */

/** How many live (unrevoked) keys one creator may hold. Plenty for scripts; caps the blast radius of a bug. */
export const MAX_ACTIVE_API_KEYS = 10;

const ApiKeyRowSchema = z.object({
    id: z.string(),
    uid: z.string(),
    name: z.string(),
    key_hint: z.string(),
    created_at: z.coerce.date(),
    last_used_at: z.coerce.date().nullable(),
    revoked_at: z.coerce.date().nullable(),
});

export interface ApiKeySummary {
    id: string;
    name: string;
    /** Last four characters of the key, for telling keys apart. */
    hint: string;
    createdAt: Date;
    lastUsedAt: Date | null;
    revokedAt: Date | null;
}

function toSummary(row: z.infer<typeof ApiKeyRowSchema>): ApiKeySummary {
    return {
        id: row.id,
        name: row.name,
        hint: row.key_hint,
        createdAt: row.created_at,
        lastUsedAt: row.last_used_at,
        revokedAt: row.revoked_at,
    };
}

/** True when `key` has this module's shape. Cheap; no I/O. */
export function isApiKey(key: string): boolean {
    return key.startsWith(API_KEY_PREFIX) && key.length > API_KEY_PREFIX.length;
}

function hashKey(key: string): string {
    return createHash('sha256').update(key).digest('hex');
}

export type CreateApiKeyResult =
    | { ok: true; key: string; summary: ApiKeySummary }
    | { ok: false; reason: 'limit_reached' };

/**
 * Mint a key for `uid`. The plaintext is returned exactly once, here.
 *
 * 32 random bytes (256 bits), so neither the key nor its digest is enumerable.
 */
export async function createApiKey(uid: string, name: string): Promise<CreateApiKeyResult> {
    const active: unknown[] = await getSql()`
        SELECT count(*)::int AS n FROM api_keys WHERE uid = ${uid} AND revoked_at IS NULL
    `;
    const { n } = z.object({ n: sqlNumber }).parse(active[0]);
    // Not atomic with the insert: two concurrent creates can land at 11. The cap
    // is a guard rail against a runaway client, not a security boundary.
    if (n >= MAX_ACTIVE_API_KEYS) return { ok: false, reason: 'limit_reached' };

    const key = `${API_KEY_PREFIX}${randomBytes(32).toString('base64url')}`;
    const id = randomBytes(12).toString('hex');
    const rows: unknown[] = await getSql()`
        INSERT INTO api_keys (id, uid, name, key_hash, key_hint)
        VALUES (${id}, ${uid}, ${name}, ${hashKey(key)}, ${key.slice(-4)})
        RETURNING id, uid, name, key_hint, created_at, last_used_at, revoked_at
    `;
    return { ok: true, key, summary: toSummary(ApiKeyRowSchema.parse(rows[0])) };
}

/** Every key `uid` has made, revoked ones included, newest first. */
export async function listApiKeys(uid: string): Promise<ApiKeySummary[]> {
    const rows: unknown[] = await getSql()`
        SELECT id, uid, name, key_hint, created_at, last_used_at, revoked_at
        FROM api_keys
        WHERE uid = ${uid}
        ORDER BY created_at DESC, id
    `;
    return rows.map((r) => toSummary(ApiKeyRowSchema.parse(r)));
}

/**
 * Revoke one of `uid`'s keys. Returns false when there is no such live key —
 * someone else's id reads exactly like a missing one.
 */
export async function revokeApiKey(uid: string, id: string): Promise<boolean> {
    const rows: unknown[] = await getSql()`
        UPDATE api_keys SET revoked_at = now()
        WHERE id = ${id} AND uid = ${uid} AND revoked_at IS NULL
        RETURNING id
    `;
    return rows.length > 0;
}

/**
 * Redeem a presented key: the owning uid and key id, or null for anything that
 * is not a live key. Records the use, so the settings page can show when a key
 * last did anything — the signal a creator needs to spot one they forgot.
 */
export async function redeemApiKey(key: string): Promise<{ uid: string; keyId: string } | null> {
    if (!isApiKey(key)) return null;
    const rows: unknown[] = await getSql()`
        UPDATE api_keys SET last_used_at = now()
        WHERE key_hash = ${hashKey(key)} AND revoked_at IS NULL
        RETURNING id, uid
    `;
    if (rows.length === 0) return null;
    const row = z.object({ id: z.string(), uid: z.string() }).parse(rows[0]);
    return { uid: row.uid, keyId: row.id };
}
