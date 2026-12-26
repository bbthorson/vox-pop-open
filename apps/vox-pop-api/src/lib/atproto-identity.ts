import { z } from 'zod';
import { getSql } from './neon.js';
import { parseRows } from './sql-rows.js';
import { resolveHandleToDid } from './atproto-handle-resolver.js';

export const DID_RE = /^did:[a-z]+:[a-zA-Z0-9._:%-]+$/;
export const HANDLE_RE = /^([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;

export interface ResolvedAtprotoIdentity {
    did: string;
    handle?: string;
}

const UserIdentityRowSchema = z.object({
    bluesky_did: z.string().nullable(),
    bluesky_handle: z.string().nullable(),
});

/**
 * Resolves a user-supplied AT Protocol identifier (a `did:...` or handle like
 * `alice.bsky.social` / `@alice.bsky.social`) to a canonical `{ did, handle? }`.
 *
 * Checks Vox Pop's `users` table first (covers existing users and local dev
 * without an outbound HTTP hop), then resolves the handle itself, by DNS or
 * HTTPS as the protocol defines (`atproto-handle-resolver.ts`), so teams can
 * invite people before they have signed in to Vox Pop, whichever PDS they are on.
 */
export async function resolveAtprotoIdentifier(
    rawIdentifier: string,
    fetchImpl: typeof fetch = fetch,
): Promise<ResolvedAtprotoIdentity | null> {
    const cleaned = rawIdentifier.trim().replace(/^@/, '').toLowerCase();
    if (!cleaned) return null;

    if (DID_RE.test(cleaned)) {
        const rows = parseRows(
            UserIdentityRowSchema,
            await getSql()`
                SELECT bluesky_did, bluesky_handle
                FROM users
                WHERE bluesky_did = ${cleaned} AND status <> 'deactivated'
                LIMIT 1
            `,
        );
        return {
            did: cleaned,
            handle: rows[0]?.bluesky_handle ?? undefined,
        };
    }

    // Local lookup by Bluesky handle or Vox Pop handle first.
    const localRows = parseRows(
        UserIdentityRowSchema,
        await getSql()`
            SELECT bluesky_did, bluesky_handle
            FROM users
            WHERE status <> 'deactivated'
              AND bluesky_did IS NOT NULL
              AND (LOWER(bluesky_handle) = ${cleaned} OR LOWER(handle) = ${cleaned})
            LIMIT 1
        `,
    );
    if (localRows[0]?.bluesky_did) {
        return {
            did: localRows[0].bluesky_did,
            handle: localRows[0].bluesky_handle ?? cleaned,
        };
    }

    if (!HANDLE_RE.test(cleaned)) return null;

    const did = await resolveHandleToDid(cleaned, fetchImpl);
    return did ? { did, handle: cleaned } : null;
}
