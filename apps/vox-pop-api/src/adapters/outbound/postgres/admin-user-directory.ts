import { z } from 'zod';
import { getSql } from '../../../lib/neon.js';
import { parseRows, sqlDate } from '../../../lib/sql-rows.js';
import { blindIndex, openPii } from '../../../lib/pii-crypto.js';

/**
 * The operator console's user lookups (`specs/admin-dashboard.md` § 6.2).
 *
 * Separate from `user-profile-read.ts` on purpose. That module answers "what
 * does this user look like to the product" and hides deactivated accounts,
 * which is right for every product read and wrong here: a support lookup that
 * cannot find a deactivated account cannot answer "why can't this person sign
 * in". It also carries provenance columns (`tier_source`, `status`) no product
 * view exposes.
 *
 * **Reads only.** Nothing here writes, and in particular the phone branch of the
 * search is an exact-match SELECT — never `ensureUserForPhone`, whose mint path
 * would create an identity as a side effect of a search.
 */

/** What the query returns: contact PII as ciphertext (`lib/pii-crypto.ts`). */
const SealedAdminUserRowSchema = z.object({
    uid: z.string(),
    handle: z.string().nullable(),
    display_name: z.string().nullable(),
    phone_ciphertext: z.string().nullable(),
    bluesky_handle: z.string().nullable(),
    bluesky_did: z.string().nullable(),
    tier: z.string(),
    tier_source: z.string().nullable(),
    tier_granted_at: sqlDate.nullable(),
    tier_granted_by: z.string().nullable(),
    status: z.string(),
    last_seen_at: sqlDate.nullable(),
    created_at: sqlDate,
});

/**
 * What callers get: the same row with the phone number decrypted. The console
 * masks the phone before showing it (`lib/admin-user-detail.ts`); decrypting
 * here keeps that one rule in one place rather than spreading ciphertext into it.
 */
export type AdminUserRow = Omit<z.infer<typeof SealedAdminUserRowSchema>, 'phone_ciphertext'> & {
    phone_number: string | null;
};

async function openRows(raw: unknown): Promise<AdminUserRow[]> {
    const rows = parseRows(SealedAdminUserRowSchema, raw);
    return Promise.all(
        rows.map(async ({ phone_ciphertext, ...row }) => ({
            ...row,
            phone_number: await openPii('users.phone', row.uid, phone_ciphertext),
        })),
    );
}

export const AdminOrgMembershipRowSchema = z.object({
    org_id: z.string(),
    name: z.string(),
    slug: z.string(),
    role: z.string(),
    joined_at: sqlDate,
});
export type AdminOrgMembershipRow = z.infer<typeof AdminOrgMembershipRowSchema>;

/** How a search string was read — returned so the screen can say so. */
type AdminUserSearchMode = 'recent' | 'phone' | 'did' | 'handle';

/**
 * Classify one search input by its shape (§ 6.2): `+` → phone, `did:` → DID,
 * anything else → handle prefix (a leading `@` dropped) *or* an exact uid. An
 * empty input lists the newest accounts, which for a console with a handful of
 * users is the most common thing an operator wants.
 */
export function classifyUserQuery(raw: string): { mode: AdminUserSearchMode; value: string } {
    const q = raw.trim();
    if (!q) return { mode: 'recent', value: '' };
    if (q.startsWith('+')) return { mode: 'phone', value: q.replace(/[\s().-]/g, '') };
    if (q.toLowerCase().startsWith('did:')) return { mode: 'did', value: q };
    return { mode: 'handle', value: q.replace(/^@/, '') };
}

const COLUMNS = `uid, handle, display_name, phone_ciphertext, bluesky_handle, bluesky_did,
    tier, tier_source, tier_granted_at, tier_granted_by, status, last_seen_at, created_at`;

/** Escape `%`, `_` and `\` so a handle fragment is matched literally by LIKE. */
function likePrefix(value: string): string {
    return `${value.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
}

export async function searchAdminUsers(raw: string, limit: number): Promise<AdminUserRow[]> {
    const { mode, value } = classifyUserQuery(raw);
    const sql = getSql();

    switch (mode) {
        case 'recent':
            return openRows(await sql.query(
                `SELECT ${COLUMNS} FROM users ORDER BY created_at DESC LIMIT $1`,
                [limit],
            ));
        case 'phone':
            // Exact match only, through the blind index: the number is not
            // stored, so prefix or partial search over it is gone by design.
            return openRows(await sql.query(
                `SELECT ${COLUMNS} FROM users WHERE phone_hash = $1 ORDER BY created_at DESC LIMIT $2`,
                [await blindIndex('users.phone', value), limit],
            ));
        case 'did':
            return openRows(await sql.query(
                `SELECT ${COLUMNS} FROM users WHERE bluesky_did = $1 ORDER BY created_at DESC LIMIT $2`,
                [value, limit],
            ));
        case 'handle':
            // An exact uid sorts first, so pasting one from a log line lands on
            // the account rather than on whatever handles share its prefix.
            return openRows(await sql.query(
                `SELECT ${COLUMNS} FROM users
                 WHERE uid = $1 OR lower(handle) LIKE $2
                 ORDER BY (uid = $1) DESC, handle ASC NULLS LAST
                 LIMIT $3`,
                [value, likePrefix(value.toLowerCase()), limit],
            ));
    }
}

/** One account by uid, deactivated or not. */
export async function getAdminUser(uid: string): Promise<AdminUserRow | null> {
    const rows = await openRows(await getSql().query(`SELECT ${COLUMNS} FROM users WHERE uid = $1`, [uid]));
    return rows[0] ?? null;
}

const DedicatedNumberRowSchema = z.object({ voxpop_number: z.string() });

/**
 * The dedicated Vox Pop number an account holds, or null. Erasure refuses an
 * account that holds one: the number is a Twilio purchase that outlives the
 * row, so it must be released first or it keeps ringing into nothing.
 *
 * The predicate is `findUidByDedicatedNumber`'s (`numberKind = 'dedicated'`,
 * or the older `tier = 'paid'`), minus its verification and deactivation
 * filters: a number that is bought but unverified still costs money.
 */
export async function getDedicatedNumber(uid: string): Promise<string | null> {
    const rows = parseRows(DedicatedNumberRowSchema, await getSql()`
        SELECT settings ->> 'voxpopNumber' AS voxpop_number
        FROM connector_configs
        WHERE owner_id = ${uid}
          AND connector_type = 'telephony'
          AND (settings ->> 'numberKind' = 'dedicated' OR settings ->> 'tier' = 'paid')
          AND settings ->> 'voxpopNumber' IS NOT NULL
        LIMIT 1
    `);
    return rows[0]?.voxpop_number ?? null;
}

/** The orgs an account belongs to, with names hydrated in the same query. */
export async function listAdminUserOrgs(uid: string): Promise<AdminOrgMembershipRow[]> {
    return parseRows(AdminOrgMembershipRowSchema, await getSql()`
        SELECT m.org_id, o.name, o.slug, m.role, m.joined_at
        FROM organization_members m
        JOIN organizations o ON o.id = m.org_id
        WHERE m.uid = ${uid}
        ORDER BY m.joined_at
    `);
}
