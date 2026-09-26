import { getSql } from '../../../lib/neon.js';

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

export interface AdminUserRow {
    uid: string;
    handle: string | null;
    display_name: string | null;
    email: string | null;
    phone_number: string | null;
    bluesky_handle: string | null;
    bluesky_did: string | null;
    tier: string;
    tier_source: string | null;
    tier_granted_at: Date | null;
    tier_granted_by: string | null;
    status: string;
    last_seen_at: Date | null;
    created_at: Date;
}

export interface AdminOrgMembershipRow {
    org_id: string;
    name: string;
    slug: string;
    role: string;
    joined_at: Date;
}

/** How a search string was read — returned so the screen can say so. */
export type AdminUserSearchMode = 'recent' | 'phone' | 'did' | 'handle';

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

const COLUMNS = `uid, handle, display_name, email, phone_number, bluesky_handle, bluesky_did,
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
            return (await sql.query(
                `SELECT ${COLUMNS} FROM users ORDER BY created_at DESC LIMIT $1`,
                [limit],
            )) as AdminUserRow[];
        case 'phone':
            return (await sql.query(
                `SELECT ${COLUMNS} FROM users WHERE phone_number = $1 ORDER BY created_at DESC LIMIT $2`,
                [value, limit],
            )) as AdminUserRow[];
        case 'did':
            return (await sql.query(
                `SELECT ${COLUMNS} FROM users WHERE bluesky_did = $1 ORDER BY created_at DESC LIMIT $2`,
                [value, limit],
            )) as AdminUserRow[];
        case 'handle':
            // An exact uid sorts first, so pasting one from a log line lands on
            // the account rather than on whatever handles share its prefix.
            return (await sql.query(
                `SELECT ${COLUMNS} FROM users
                 WHERE uid = $1 OR lower(handle) LIKE $2
                 ORDER BY (uid = $1) DESC, handle ASC NULLS LAST
                 LIMIT $3`,
                [value, likePrefix(value.toLowerCase()), limit],
            )) as AdminUserRow[];
    }
}

/** One account by uid, deactivated or not. */
export async function getAdminUser(uid: string): Promise<AdminUserRow | null> {
    const rows = (await getSql().query(`SELECT ${COLUMNS} FROM users WHERE uid = $1`, [
        uid,
    ])) as AdminUserRow[];
    return rows[0] ?? null;
}

/** The orgs an account belongs to, with names hydrated in the same query. */
export async function listAdminUserOrgs(uid: string): Promise<AdminOrgMembershipRow[]> {
    return (await getSql()`
        SELECT m.org_id, o.name, o.slug, m.role, m.joined_at
        FROM organization_members m
        JOIN organizations o ON o.id = m.org_id
        WHERE m.uid = ${uid}
        ORDER BY m.joined_at
    `) as AdminOrgMembershipRow[];
}
