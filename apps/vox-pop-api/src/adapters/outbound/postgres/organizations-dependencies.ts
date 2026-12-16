import { randomBytes } from 'node:crypto';
import {
    OrganizationRecordSchema,
    OrganizationMemberRecordSchema,
    OrgInviteRecordSchema,
} from 'shared/types/records';
import type {
    OrganizationRecord,
    OrganizationMemberRecord,
    OrgInviteRecord,
} from 'shared/types/records';
import type { OrganizationDependencies } from '@vox-pop/hosted';
import { ConflictError, ForbiddenError, NotFoundError } from 'shared/errors';
import { z } from 'zod';
import { getPool, getSql } from '../../../lib/neon.js';
import { parseRows, sqlDate, sqlNumber } from '../../../lib/sql-rows.js';
import { loadUserProfile } from './user-profile-read.js';

/**
 * Organizations: three tables (`organizations`, `organization_members`,
 * `organization_invites`).
 * `specs/organizations.md` is candid that the container ships and nothing is
 * scoped by it yet, and there is one organization in production with one
 * member.
 *
 * "Every organization this user belongs to" is a join
 * (`getOrganizationsForMember`), so nothing is denormalized onto the user row
 * and no membership-sync step runs after a membership write. `org_id` is the
 * primary key's first column, so there is no second copy of it to disagree
 * with.
 *
 * ## Slug uniqueness has two enforcers, deliberately
 *
 * A slug is reserved twice: as a `UNIQUE` column on this table, and as a row in
 * `handles` under the `'system'` sentinel — because organizations and users
 * share one public namespace and `GET /resolve/:handle` composes both halves.
 * The `handles` row is the one that makes a *user* unable to claim an org's
 * slug; the column is what makes a second *org* unable to. Either alone leaves a
 * hole, so both fire, and both map to `ConflictError` rather than a raw 23505 so
 * the route answers 409 instead of 500.
 *
 * Note that the one organization in production predates the reservation code and
 * therefore holds no `handles` row. The backfill copies what exists rather than
 * repairing it; what protects that slug meanwhile is the explicit
 * `organizations`-table cross-check in `user-identity-write.ts`.
 */

/** `pg` and PGlite both surface SQLSTATE on `.code`. */
const UNIQUE_VIOLATION = '23505';

function isUniqueViolation(err: unknown): boolean {
    return (
        typeof err === 'object' &&
        err !== null &&
        (err as { code?: string }).code === UNIQUE_VIOLATION
    );
}

/**
 * A 20-character alphanumeric document id, minted without a round trip.
 *
 * `newOrganizationId` / `newInviteId` exist precisely so the service can stamp
 * an id onto a record before deciding to persist it. The shape matches the ids
 * already stored, from the same reasoning as `newUid` in `user-auth.ts`:
 * opaque, no separators, and indistinguishable from existing rows.
 */
const ID_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

function newId(length = 20): string {
    const out: string[] = [];
    while (out.length < length) {
        for (const byte of randomBytes(length)) {
            if (byte >= 248) continue; // 248 = 4 * 62; keeps the modulo uniform
            out.push(ID_ALPHABET[byte % 62]!);
            if (out.length === length) break;
        }
    }
    return out.join('');
}

const OrgRowSchema = z.object({
    id: z.string(),
    name: z.string(),
    slug: z.string(),
    avatar_url: z.string().nullable(),
    website_url: z.string().nullable(),
    description: z.string().nullable(),
    owner_id: z.string(),
    domain: z.string().nullable(),
    domain_verified: z.boolean(),
    domain_verification_token: z.string().nullable(),
    billing_email: z.string().nullable(),
    tier: z.string(),
    stripe_customer_id: z.string().nullable(),
    subscription_status: z.string().nullable(),
    created_at: sqlDate,
});
type OrgRow = z.infer<typeof OrgRowSchema>;

/**
 * `OrganizationRecordSchema` distinguishes `.nullable()` from `.optional()` the
 * same way `ProfileViewSchema` does, and for the same reason — `domain` and
 * `billingEmail` are nullable because a cleared field stores null, while
 * `avatarUrl`, `websiteUrl`, `description`, `domainVerificationToken`,
 * `stripeCustomerId` and `subscriptionStatus` are optional-only and reject one.
 */
function nullToUndefined<T>(value: T | null): T | undefined {
    return value === null ? undefined : value;
}

function rowToOrg(row: OrgRow): OrganizationRecord {
    return OrganizationRecordSchema.parse({
        id: row.id,
        name: row.name,
        slug: row.slug,
        avatarUrl: nullToUndefined(row.avatar_url),
        websiteUrl: nullToUndefined(row.website_url),
        description: nullToUndefined(row.description),
        ownerId: row.owner_id,
        createdAt: row.created_at,
        domain: row.domain,
        domainVerified: row.domain_verified,
        domainVerificationToken: nullToUndefined(row.domain_verification_token),
        billingEmail: row.billing_email,
        tier: row.tier,
        stripeCustomerId: nullToUndefined(row.stripe_customer_id),
        subscriptionStatus: nullToUndefined(row.subscription_status),
    });
}

const MemberRowSchema = z.object({
    org_id: z.string(),
    uid: z.string(),
    role: z.string(),
    joined_at: sqlDate,
    invited_by: z.string().nullable(),
});
type MemberRow = z.infer<typeof MemberRowSchema>;

function rowToMember(row: MemberRow): OrganizationMemberRecord {
    return OrganizationMemberRecordSchema.parse({
        orgId: row.org_id,
        // The column is `uid`, per § 5's mapping table; the record has always
        // called it `userId`. This line is where the two names meet, and it is
        // the only place either spelling has to be known.
        userId: row.uid,
        role: row.role,
        joinedAt: row.joined_at,
        invitedBy: nullToUndefined(row.invited_by),
    });
}

const InviteRowSchema = z.object({
    id: z.string(),
    org_id: z.string(),
    target_did: z.string(),
    target_handle: z.string().nullable(),
    role: z.string(),
    invited_by: z.string(),
    status: z.string(),
    created_at: sqlDate,
    expires_at: sqlDate,
});
type InviteRow = z.infer<typeof InviteRowSchema>;

function rowToInvite(row: InviteRow): OrgInviteRecord {
    return OrgInviteRecordSchema.parse({
        id: row.id,
        orgId: row.org_id,
        targetDid: row.target_did,
        targetHandle: nullToUndefined(row.target_handle),
        role: row.role,
        invitedBy: row.invited_by,
        status: row.status,
        createdAt: row.created_at,
        expiresAt: row.expires_at,
    });
}

/**
 * Column assignments for `updateOrganization`.
 *
 * Same shape and same reason as `SETTERS` in `user-identity-write.ts`: the
 * caller sends a partial, so a fixed statement would null every field it
 * omitted, and building one from a table keeps "which fields may an update
 * touch" answerable in one place. `id`, `ownerId` and `createdAt` are absent
 * because they are immutable.
 */
const ORG_SETTERS: Record<string, string> = {
    name: 'name',
    slug: 'slug',
    avatarUrl: 'avatar_url',
    websiteUrl: 'website_url',
    description: 'description',
    domain: 'domain',
    domainVerified: 'domain_verified',
    domainVerificationToken: 'domain_verification_token',
    billingEmail: 'billing_email',
    tier: 'tier',
    stripeCustomerId: 'stripe_customer_id',
    subscriptionStatus: 'subscription_status',
};

export const postgresOrganizationDependencies: OrganizationDependencies = {
    async getOrganizationBySlug(slug: string) {
        const rows = parseRows(OrgRowSchema, await getSql()`
            SELECT id, name, slug, avatar_url, website_url, description, owner_id, domain,
                   domain_verified, domain_verification_token, billing_email, tier,
                   stripe_customer_id, subscription_status, created_at
            FROM organizations WHERE slug = ${slug}
        `);
        return rows[0] ? rowToOrg(rows[0]) : null;
    },

    async getMemberRole(orgId: string, userId: string) {
        // A blank id is not a member of anything, so answer that directly
        // rather than querying for it.
        if (!orgId || !orgId.trim() || !userId || !userId.trim()) return null;
        const rows = parseRows(z.object({ role: z.string() }), await getSql()`
            SELECT role FROM organization_members WHERE org_id = ${orgId} AND uid = ${userId}
        `);
        const role = rows[0]?.role;
        // Unrecognised roles read as "not a member" rather than throwing, which
        // is why `role` carries no CHECK constraint. See 0004.
        if (role === 'owner' || role === 'admin' || role === 'member') return role;
        return null;
    },

    newOrganizationId(): string {
        return newId();
    },

    async saveOrganization(record: OrganizationRecord) {
        await getSql()`
            INSERT INTO organizations (
                id, name, slug, avatar_url, website_url, description, owner_id, domain,
                domain_verified, domain_verification_token, billing_email, tier,
                stripe_customer_id, subscription_status, created_at
            ) VALUES (
                ${record.id}, ${record.name}, ${record.slug}, ${record.avatarUrl ?? null},
                ${record.websiteUrl ?? null}, ${record.description ?? null}, ${record.ownerId},
                ${record.domain ?? null}, ${record.domainVerified},
                ${record.domainVerificationToken ?? null}, ${record.billingEmail ?? null},
                ${record.tier}, ${record.stripeCustomerId ?? null},
                ${record.subscriptionStatus ?? null}, ${record.createdAt}
            )
            ON CONFLICT (id) DO UPDATE SET
                name = EXCLUDED.name,
                slug = EXCLUDED.slug,
                avatar_url = EXCLUDED.avatar_url,
                website_url = EXCLUDED.website_url,
                description = EXCLUDED.description,
                owner_id = EXCLUDED.owner_id,
                domain = EXCLUDED.domain,
                domain_verified = EXCLUDED.domain_verified,
                domain_verification_token = EXCLUDED.domain_verification_token,
                billing_email = EXCLUDED.billing_email,
                tier = EXCLUDED.tier,
                stripe_customer_id = EXCLUDED.stripe_customer_id,
                subscription_status = EXCLUDED.subscription_status
        `;
    },

    /**
     * Create an organization together with its owner, and reserve its slug.
     *
     * Transactional so the reservation in `handles` is atomic with the org and
     * member writes — closing the shared-namespace race where a user could claim
     * the same slug via `POST /handles/claim` between the check and the create.
     * The reservation uses `'system'` as the uid so it cannot be confused with a
     * user handle.
     *
     * `ConflictError` rather than a bare error for either collision: the route's
     * pre-check only sees other *orgs*, so a slug already held by a *user* can
     * only be caught here — and it has to surface as a 409, not a 500.
     */
    async createOrganizationWithOwner(org: OrganizationRecord, owner: OrganizationMemberRecord) {
        const client = await getPool().connect();
        try {
            await client.query('BEGIN');
            await client.query(
                `INSERT INTO organizations (
                     id, name, slug, avatar_url, website_url, description, owner_id, domain,
                     domain_verified, domain_verification_token, billing_email, tier,
                     stripe_customer_id, subscription_status, created_at
                 ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
                [
                    org.id, org.name, org.slug, org.avatarUrl ?? null, org.websiteUrl ?? null,
                    org.description ?? null, org.ownerId, org.domain ?? null, org.domainVerified,
                    org.domainVerificationToken ?? null, org.billingEmail ?? null, org.tier,
                    org.stripeCustomerId ?? null, org.subscriptionStatus ?? null, org.createdAt,
                ],
            );
            await client.query(
                `INSERT INTO organization_members (org_id, uid, role, joined_at, invited_by)
                 VALUES ($1, $2, $3, $4, $5)`,
                [owner.orgId, owner.userId, owner.role, owner.joinedAt, owner.invitedBy ?? null],
            );
            await client.query(
                `INSERT INTO handles (handle, uid, org_id, created_at)
                 VALUES ($1, 'system', $2, $3)`,
                [org.slug, org.id, org.createdAt],
            );
            await client.query('COMMIT');
        } catch (err) {
            await client.query('ROLLBACK').catch(() => {});
            if (isUniqueViolation(err)) throw new ConflictError('Handle already taken');
            throw err;
        } finally {
            client.release();
        }
    },

    async getOrganizationById(orgId: string) {
        if (!orgId || !orgId.trim()) return null;
        const rows = parseRows(OrgRowSchema, await getSql()`
            SELECT id, name, slug, avatar_url, website_url, description, owner_id, domain,
                   domain_verified, domain_verification_token, billing_email, tier,
                   stripe_customer_id, subscription_status, created_at
            FROM organizations WHERE id = ${orgId}
        `);
        return rows[0] ? rowToOrg(rows[0]) : null;
    },

    /**
     * Every organization this user belongs to.
     *
     * The `collectionGroup` query, the path-derived org ids, the chunked
     * thousand-reference batch fetch — all of it is this join. See the module
     * header for what each of those was defending against.
     */
    async getOrganizationsForMember(userId: string) {
        if (!userId || !userId.trim()) return [];
        const rows = parseRows(OrgRowSchema, await getSql()`
            SELECT o.id, o.name, o.slug, o.avatar_url, o.website_url, o.description, o.owner_id,
                   o.domain, o.domain_verified, o.domain_verification_token, o.billing_email,
                   o.tier, o.stripe_customer_id, o.subscription_status, o.created_at
            FROM organizations o
            JOIN organization_members m ON m.org_id = o.id
            WHERE m.uid = ${userId}
            ORDER BY o.created_at
        `);
        return rows.map(rowToOrg);
    },

    /**
     * Apply a partial update, moving the slug reservation when the slug changes.
     *
     * A rename MOVES the org's row in `handles`. This path used to be a bare
     * document update, so a rename left the old slug reserved forever and never
     * claimed the new one — two live bugs: the org's real slug sat unreserved, so
     * a user could claim it as their personal handle and make
     * `GET /resolve/:handle` ambiguous; and the abandoned slug stayed permanently
     * unclaimable by anyone. Claim-and-release in one transaction, mirroring
     * `updateUserProfile`, so the org row and its reservation cannot disagree.
     *
     * Column names come from `ORG_SETTERS` and never from the caller; every
     * value is a parameter.
     */
    async updateOrganization(orgId: string, updates: Partial<OrganizationRecord>) {
        const assignments: string[] = [];
        const values: unknown[] = [orgId];
        for (const [key, column] of Object.entries(ORG_SETTERS)) {
            const value = (updates as Record<string, unknown>)[key];
            if (value === undefined) continue;
            values.push(value);
            assignments.push(`${column} = $${values.length}`);
        }
        if (assignments.length === 0) return;

        // Fast path — nothing here touches the shared handle namespace.
        if (updates.slug === undefined) {
            await getSql().query(
                `UPDATE organizations SET ${assignments.join(', ')} WHERE id = $1`,
                values,
            );
            return;
        }

        const nextSlug = updates.slug;
        const client = await getPool().connect();
        try {
            await client.query('BEGIN');

            const current = await client.query(
                'SELECT slug FROM organizations WHERE id = $1 FOR UPDATE',
                [orgId],
            );
            const currentSlug = parseRows(z.object({ slug: z.string().nullable().optional() }), current.rows)[0]?.slug ?? undefined;

            // A no-op rename must not release its own reservation.
            if (nextSlug !== currentSlug) {
                const held = await client.query(
                    'SELECT org_id FROM handles WHERE handle = $1 FOR UPDATE',
                    [nextSlug],
                );
                // Held by a user handle, or by another org. The route pre-checks
                // orgs only; this is the authoritative check for both.
                if (held.rows.length > 0 && held.rows[0]!.org_id !== orgId) {
                    throw new ConflictError('Handle already taken');
                }
                if (held.rows.length === 0) {
                    await client.query(
                        `INSERT INTO handles (handle, uid, org_id) VALUES ($1, 'system', $2)`,
                        [nextSlug, orgId],
                    );
                }
                // Release the old slug back into circulation. Deleting a missing
                // row is a no-op, which covers orgs created before the
                // reservation existed — including the one in production.
                if (currentSlug) {
                    await client.query('DELETE FROM handles WHERE handle = $1', [currentSlug]);
                }
            }

            await client.query(
                `UPDATE organizations SET ${assignments.join(', ')} WHERE id = $1`,
                values,
            );
            await client.query('COMMIT');
        } catch (err) {
            await client.query('ROLLBACK').catch(() => {});
            if (isUniqueViolation(err)) throw new ConflictError('Handle already taken');
            throw err;
        } finally {
            client.release();
        }
    },

    async deleteOrganization(orgId: string) {
        const client = await getPool().connect();
        try {
            await client.query('BEGIN');
            const current = await client.query('SELECT slug FROM organizations WHERE id = $1 FOR UPDATE', [orgId]);
            const slug = parseRows(z.object({ slug: z.string().nullable().optional() }), current.rows)[0]?.slug ?? undefined;
            await client.query('DELETE FROM organizations WHERE id = $1', [orgId]);
            if (slug) {
                await client.query(
                    `DELETE FROM handles WHERE org_id = $1 OR (handle = $2 AND uid = 'system')`,
                    [orgId, slug],
                );
            } else {
                await client.query('DELETE FROM handles WHERE org_id = $1', [orgId]);
            }
            await client.query('COMMIT');
        } catch (err) {
            await client.query('ROLLBACK').catch(() => {});
            throw err;
        } finally {
            client.release();
        }
    },

    async transferOwnership(orgId: string, currentOwnerId: string, newOwnerId: string) {
        const client = await getPool().connect();
        try {
            await client.query('BEGIN');
            await client.query('UPDATE organizations SET owner_id = $1 WHERE id = $2', [newOwnerId, orgId]);
            await client.query(
                `UPDATE organization_members SET role = 'admin' WHERE org_id = $1 AND uid = $2`,
                [orgId, currentOwnerId],
            );
            await client.query(
                `UPDATE organization_members SET role = 'owner' WHERE org_id = $1 AND uid = $2`,
                [orgId, newOwnerId],
            );
            await client.query('COMMIT');
        } catch (err) {
            await client.query('ROLLBACK').catch(() => {});
            throw err;
        } finally {
            client.release();
        }
    },

    async listMembers(orgId: string) {
        if (!orgId || !orgId.trim()) return [];
        const rows = parseRows(MemberRowSchema, await getSql()`
            SELECT org_id, uid, role, joined_at, invited_by
            FROM organization_members WHERE org_id = ${orgId}
            ORDER BY joined_at
        `);
        return rows.map(rowToMember);
    },

    async saveMember(record: OrganizationMemberRecord) {
        await getSql()`
            INSERT INTO organization_members (org_id, uid, role, joined_at, invited_by)
            VALUES (${record.orgId}, ${record.userId}, ${record.role}, ${record.joinedAt},
                    ${record.invitedBy ?? null})
            ON CONFLICT (org_id, uid) DO NOTHING
        `;
    },

    async acceptInviteTransaction(
        orgId: string,
        inviteId: string,
        userId: string,
        callerDid: string,
        now: Date,
    ) {
        const client = await getPool().connect();
        try {
            await client.query('BEGIN');

            const existingMember = await client.query(
                'SELECT role FROM organization_members WHERE org_id = $1 AND uid = $2 FOR UPDATE',
                [orgId, userId],
            );
            if (existingMember.rows.length > 0) {
                await client.query('ROLLBACK');
                throw new ConflictError('User is already a member');
            }

            const claimed = await client.query(
                `UPDATE organization_invites
                 SET status = 'accepted'
                 WHERE id = $1 AND org_id = $2 AND target_did = $3 AND status = 'pending' AND expires_at > $4
                 RETURNING id, org_id, target_did, target_handle, role, invited_by, status, created_at, expires_at`,
                [inviteId, orgId, callerDid, now],
            );

            if (claimed.rows.length === 0) {
                const lookup = await client.query(
                    'SELECT target_did, status, expires_at FROM organization_invites WHERE id = $1 AND org_id = $2',
                    [inviteId, orgId],
                );
                if (lookup.rows.length === 0) {
                    await client.query('ROLLBACK');
                    throw new NotFoundError('Invite not found');
                }
                const [row] = parseRows(
                    z.object({ target_did: z.string(), status: z.string(), expires_at: sqlDate }),
                    lookup.rows,
                );
                if (row && row.target_did !== callerDid) {
                    await client.query('ROLLBACK');
                    throw new ForbiddenError('This invite is addressed to a different account');
                }
                if (row && row.status === 'pending' && row.expires_at <= now) {
                    await client.query(
                        `UPDATE organization_invites SET status = 'expired' WHERE id = $1 AND org_id = $2 AND status = 'pending'`,
                        [inviteId, orgId],
                    );
                    await client.query('COMMIT');
                    throw new ConflictError('Invite has expired');
                }
                await client.query('ROLLBACK');
                throw new ConflictError('Invite is no longer valid');
            }

            const [inviteRow] = parseRows(InviteRowSchema, claimed.rows);
            if (!inviteRow) {
                await client.query('ROLLBACK');
                throw new NotFoundError('Invite not found');
            }

            const inserted = await client.query(
                `INSERT INTO organization_members (org_id, uid, role, joined_at, invited_by)
                 VALUES ($1, $2, $3, $4, $5)
                 ON CONFLICT (org_id, uid) DO NOTHING
                 RETURNING org_id`,
                [orgId, userId, inviteRow.role, now, inviteRow.invited_by],
            );
            if (inserted.rows.length === 0) {
                await client.query('ROLLBACK');
                throw new ConflictError('User is already a member');
            }

            await client.query('COMMIT');
            return OrganizationMemberRecordSchema.parse({
                orgId,
                userId,
                role: inviteRow.role,
                joinedAt: now,
                invitedBy: inviteRow.invited_by,
            });
        } catch (err) {
            await client.query('ROLLBACK').catch(() => {});
            throw err;
        } finally {
            client.release();
        }
    },

    async updateMemberRole(orgId: string, userId: string, role: 'admin' | 'member') {
        await getSql()`
            UPDATE organization_members SET role = ${role}
            WHERE org_id = ${orgId} AND uid = ${userId}
        `;
    },

    async deleteMember(orgId: string, userId: string) {
        await getSql()`
            DELETE FROM organization_members WHERE org_id = ${orgId} AND uid = ${userId}
        `;
    },

    newInviteId(): string {
        return newId();
    },

    async saveInvite(record: OrgInviteRecord) {
        await getSql()`
            INSERT INTO organization_invites
                (id, org_id, target_did, target_handle, role, invited_by, status, created_at, expires_at)
            VALUES (${record.id}, ${record.orgId}, ${record.targetDid}, ${record.targetHandle ?? null},
                    ${record.role}, ${record.invitedBy}, ${record.status}, ${record.createdAt},
                    ${record.expiresAt})
            ON CONFLICT (id) DO UPDATE
                SET target_did = EXCLUDED.target_did,
                    target_handle = EXCLUDED.target_handle,
                    role = EXCLUDED.role,
                    status = EXCLUDED.status,
                    expires_at = EXCLUDED.expires_at
        `;
    },

    async getInviteById(orgId: string, inviteId: string) {
        const rows = parseRows(InviteRowSchema, await getSql()`
            SELECT id, org_id, target_did, target_handle, role, invited_by, status, created_at, expires_at
            FROM organization_invites WHERE id = ${inviteId} AND org_id = ${orgId}
        `);
        return rows[0] ? rowToInvite(rows[0]) : null;
    },

    async listOrgInvites(orgId: string) {
        if (!orgId || !orgId.trim()) return [];
        const rows = parseRows(InviteRowSchema, await getSql()`
            SELECT id, org_id, target_did, target_handle, role, invited_by, status, created_at, expires_at
            FROM organization_invites
            WHERE org_id = ${orgId} AND status = 'pending'
            ORDER BY created_at DESC
        `);
        return rows.map(rowToInvite);
    },

    async listPendingInvitesForDid(targetDid: string, now: Date) {
        if (!targetDid || !targetDid.trim()) return [];
        const rows = parseRows(InviteRowSchema, await getSql()`
            SELECT id, org_id, target_did, target_handle, role, invited_by, status, created_at, expires_at
            FROM organization_invites
            WHERE target_did = ${targetDid} AND status = 'pending' AND expires_at > ${now}
            ORDER BY created_at DESC
        `);
        return rows.map(rowToInvite);
    },

    async updateInviteStatus(orgId: string, inviteId: string, status: OrgInviteRecord['status']) {
        await getSql()`
            UPDATE organization_invites SET status = ${status}
            WHERE id = ${inviteId} AND org_id = ${orgId}
        `;
    },

    // --- View hydration reads (folded into OrganizationService in Phase A3) ---

    async countOrgMembers(orgId: string) {
        const rows = parseRows(z.object({ n: sqlNumber }), await getSql()`
            SELECT count(*)::int AS n FROM organization_members WHERE org_id = ${orgId}
        `);
        return rows[0]?.n ?? 0;
    },

    async loadUser(id: string) {
        return loadUserProfile(id);
    },

    async getOrgName(orgId: string) {
        if (!orgId || !orgId.trim()) return null;
        const rows = parseRows(z.object({ name: z.string() }), await getSql()`
            SELECT name FROM organizations WHERE id = ${orgId}
        `);
        return rows[0]?.name || null;
    },

    now(): Date {
        return new Date();
    },
};
