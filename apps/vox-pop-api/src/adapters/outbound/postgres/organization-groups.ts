import type { AuthStore } from '@bbthorson/atproto-cf-auth/server';
import {
    OrgGroupConnectionSchema,
    type OrgGroupConnection,
    type OrgGroupDialect,
    type OrgGroupSessionStatus,
} from '@vox-pop/shared/types/records';
import { z } from 'zod';
import { getSql } from '../../../lib/neon.js';
import { parseRows, sqlDate } from '../../../lib/sql-rows.js';

/**
 * Postgres persistence for Atmosphere Groups (Phase 6 Milestone 1):
 *   - `atproto_group_oauth`: `AuthStore` over Neon HTTP `getSql()`, holding
 *     sealed OAuth states, start handoff tokens, and long-lived confidential
 *     group OAuth sessions.
 *   - `organization_groups`: 1:1 link between a Vox Pop org and its Atmosphere
 *     Group DID, host URL, authorizing admin, and session health state.
 */

const OrgGroupRowSchema = z.object({
    org_id: z.string(),
    group_did: z.string(),
    group_handle: z.string().nullable(),
    group_host_url: z.string(),
    dialect: z.enum(['org.atgrp', 'fyi.opensocial']),
    authorized_by_user_id: z.string(),
    authorized_by_did: z.string().nullable(),
    granted_scope: z.string().nullable(),
    session_status: z.enum(['active', 'needs_reauth', 'revoked']),
    session_error: z.string().nullable(),
    last_verified_at: sqlDate.nullable(),
    connected_at: sqlDate,
    updated_at: sqlDate,
});

const ValueRowSchema = z.object({ value: z.string() });
const IdRowSchema = z.object({ org_id: z.string() });
const KeyRowSchema = z.object({ key: z.string() });

function rowToOrgGroup(row: z.infer<typeof OrgGroupRowSchema>): OrgGroupConnection {
    return OrgGroupConnectionSchema.parse({
        orgId: row.org_id,
        groupDid: row.group_did,
        ...(row.group_handle ? { groupHandle: row.group_handle } : {}),
        groupHostUrl: row.group_host_url,
        dialect: row.dialect,
        authorizedByUserId: row.authorized_by_user_id,
        ...(row.authorized_by_did ? { authorizedByDid: row.authorized_by_did } : {}),
        ...(row.granted_scope ? { grantedScope: row.granted_scope } : {}),
        sessionStatus: row.session_status,
        ...(row.session_error ? { sessionError: row.session_error } : {}),
        ...(row.last_verified_at ? { lastVerifiedAt: row.last_verified_at } : {}),
        connectedAt: row.connected_at,
        updatedAt: row.updated_at,
    });
}

/**
 * `@bbthorson/atproto-cf-auth` store backed by `atproto_group_oauth` over Neon's
 * one-shot HTTP `getSql()` handle (DDL owned by migration `0027`).
 */
export function createGroupOAuthStore(): AuthStore {
    return {
        async get(key) {
            const nowMs = Date.now();
            const raw = await getSql()`
                SELECT value FROM atproto_group_oauth
                WHERE key = ${key} AND expires_at > ${nowMs}
                LIMIT 1
            `;
            const rows = parseRows(ValueRowSchema, raw);
            return rows[0]?.value;
        },
        async set(key, value, ttlSeconds) {
            const nowMs = Date.now();
            if (key.startsWith('state:')) {
                await getSql()`DELETE FROM atproto_group_oauth WHERE expires_at <= ${nowMs}`;
            }
            const expiresAt = nowMs + Math.ceil(ttlSeconds * 1000);
            await getSql()`
                INSERT INTO atproto_group_oauth (key, value, expires_at)
                VALUES (${key}, ${value}, ${expiresAt})
                ON CONFLICT (key) DO UPDATE SET
                    value = EXCLUDED.value,
                    expires_at = EXCLUDED.expires_at
            `;
        },
        async delete(key) {
            await getSql()`DELETE FROM atproto_group_oauth WHERE key = ${key}`;
        },
    };
}

/** Housekeeping sweep for `lib/ttl-sweep.ts`. */
export async function deleteExpiredGroupOAuthEntries(): Promise<number> {
    const nowMs = Date.now();
    const raw = await getSql()`
        DELETE FROM atproto_group_oauth
        WHERE expires_at <= ${nowMs}
        RETURNING key
    `;
    return parseRows(KeyRowSchema, raw).length;
}

export async function getOrgGroup(orgId: string): Promise<OrgGroupConnection | null> {
    const raw = await getSql()`
        SELECT org_id, group_did, group_handle, group_host_url, dialect,
               authorized_by_user_id, authorized_by_did, granted_scope,
               session_status, session_error, last_verified_at,
               connected_at, updated_at
        FROM organization_groups
        WHERE org_id = ${orgId}
        LIMIT 1
    `;
    const rows = parseRows(OrgGroupRowSchema, raw);
    return rows[0] ? rowToOrgGroup(rows[0]) : null;
}

export async function getOrgGroupByDid(groupDid: string): Promise<OrgGroupConnection | null> {
    const raw = await getSql()`
        SELECT org_id, group_did, group_handle, group_host_url, dialect,
               authorized_by_user_id, authorized_by_did, granted_scope,
               session_status, session_error, last_verified_at,
               connected_at, updated_at
        FROM organization_groups
        WHERE group_did = ${groupDid}
        LIMIT 1
    `;
    const rows = parseRows(OrgGroupRowSchema, raw);
    return rows[0] ? rowToOrgGroup(rows[0]) : null;
}

export async function getOrgGroupByHandle(groupHandle: string): Promise<OrgGroupConnection | null> {
    const cleaned = groupHandle.trim().replace(/^@/, '').toLowerCase();
    if (!cleaned) return null;
    const raw = await getSql()`
        SELECT org_id, group_did, group_handle, group_host_url, dialect,
               authorized_by_user_id, authorized_by_did, granted_scope,
               session_status, session_error, last_verified_at,
               connected_at, updated_at
        FROM organization_groups
        WHERE LOWER(group_handle) = LOWER(${cleaned})
        LIMIT 1
    `;
    const rows = parseRows(OrgGroupRowSchema, raw);
    return rows[0] ? rowToOrgGroup(rows[0]) : null;
}

export interface UpsertOrgGroupInput {
    orgId: string;
    groupDid: string;
    groupHandle?: string;
    groupHostUrl: string;
    dialect?: OrgGroupDialect;
    authorizedByUserId: string;
    authorizedByDid?: string;
    grantedScope?: string;
    sessionStatus?: OrgGroupSessionStatus;
    sessionError?: string | null;
    lastVerifiedAt?: Date | null;
}

export async function upsertOrgGroup(input: UpsertOrgGroupInput): Promise<OrgGroupConnection> {
    const now = new Date();
    const dialect = input.dialect ?? 'org.atgrp';
    const sessionStatus = input.sessionStatus ?? 'active';
    const lastVerifiedAt = input.lastVerifiedAt === undefined ? now : input.lastVerifiedAt;
    const raw = await getSql()`
        INSERT INTO organization_groups (
            org_id, group_did, group_handle, group_host_url, dialect,
            authorized_by_user_id, authorized_by_did, granted_scope,
            session_status, session_error, last_verified_at,
            connected_at, updated_at
        ) VALUES (
            ${input.orgId},
            ${input.groupDid},
            ${input.groupHandle ?? null},
            ${input.groupHostUrl},
            ${dialect},
            ${input.authorizedByUserId},
            ${input.authorizedByDid ?? null},
            ${input.grantedScope ?? null},
            ${sessionStatus},
            ${input.sessionError ?? null},
            ${lastVerifiedAt},
            ${now},
            ${now}
        )
        ON CONFLICT (org_id) DO UPDATE SET
            group_did = EXCLUDED.group_did,
            group_handle = COALESCE(EXCLUDED.group_handle, organization_groups.group_handle),
            group_host_url = EXCLUDED.group_host_url,
            dialect = EXCLUDED.dialect,
            authorized_by_user_id = EXCLUDED.authorized_by_user_id,
            authorized_by_did = EXCLUDED.authorized_by_did,
            granted_scope = COALESCE(EXCLUDED.granted_scope, organization_groups.granted_scope),
            session_status = EXCLUDED.session_status,
            session_error = EXCLUDED.session_error,
            last_verified_at = EXCLUDED.last_verified_at,
            updated_at = EXCLUDED.updated_at
        RETURNING org_id, group_did, group_handle, group_host_url, dialect,
                  authorized_by_user_id, authorized_by_did, granted_scope,
                  session_status, session_error, last_verified_at,
                  connected_at, updated_at
    `;
    const rows = parseRows(OrgGroupRowSchema, raw);
    return rowToOrgGroup(rows[0]!);
}

export async function updateOrgGroupSessionStatus(
    orgId: string,
    status: OrgGroupSessionStatus,
    options: { sessionError?: string | null; lastVerifiedAt?: Date } = {},
): Promise<OrgGroupConnection | null> {
    const now = new Date();
    const lastVerifiedAt = options.lastVerifiedAt ?? (status === 'active' ? now : undefined);
    const raw = await getSql()`
        UPDATE organization_groups
        SET session_status = ${status},
            session_error = ${options.sessionError ?? null},
            last_verified_at = COALESCE(${lastVerifiedAt ?? null}, last_verified_at),
            updated_at = ${now}
        WHERE org_id = ${orgId}
        RETURNING org_id, group_did, group_handle, group_host_url, dialect,
                  authorized_by_user_id, authorized_by_did, granted_scope,
                  session_status, session_error, last_verified_at,
                  connected_at, updated_at
    `;
    const rows = parseRows(OrgGroupRowSchema, raw);
    return rows[0] ? rowToOrgGroup(rows[0]) : null;
}

export async function deleteOrgGroup(orgId: string): Promise<boolean> {
    const raw = await getSql()`
        DELETE FROM organization_groups
        WHERE org_id = ${orgId}
        RETURNING org_id
    `;
    return parseRows(IdRowSchema, raw).length > 0;
}
