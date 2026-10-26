import { AdminAuditEntrySchema, type AdminAuditEntry } from 'shared/api-codecs';
import { z } from 'zod';
import { getSql } from '../../../lib/neon.js';
import { parseRows, sqlDate } from '../../../lib/sql-rows.js';
import { logger } from '../../../lib/logger.js';

/**
 * The operator console's audit log — Postgres `admin_audit`
 * (`specs/admin-dashboard.md` § 7, `migrations/0009_admin_audit.sql`).
 *
 * Two writes per action: `beginAdminAudit` inserts the row before the action
 * runs, `completeAdminAudit` fills in its outcome afterwards. The migration's
 * header explains why the insert comes first, and its trigger is what keeps the
 * table append-only — nothing in this module can edit a row after its result is
 * set, because the database refuses it.
 */

export interface AdminAuditStart {
    actorDid: string;
    action: string;
    targetType: AdminAuditEntry['targetType'];
    targetId: string;
    reason: string;
    requestId: string;
    params?: Record<string, unknown>;
}

const JsonObjectSchema = z.record(z.string(), z.unknown());

const AuditRowSchema = z.object({
    id: z.string(),
    actor_did: z.string(),
    action: z.string(),
    target_type: z.string(),
    target_id: z.string(),
    reason: z.string(),
    request_id: z.string(),
    params: JsonObjectSchema.nullable(),
    result: JsonObjectSchema.nullable(),
    created_at: sqlDate,
});

/** Insert the row for an action about to run. Throws on failure — callers must not act then. */
export async function beginAdminAudit(entry: AdminAuditStart): Promise<string> {
    const [row] = parseRows(z.object({ id: z.string() }), await getSql()`
        INSERT INTO admin_audit
            (actor_did, action, target_type, target_id, reason, request_id, params)
        VALUES (
            ${entry.actorDid}, ${entry.action}, ${entry.targetType}, ${entry.targetId},
            ${entry.reason}, ${entry.requestId},
            ${entry.params ? JSON.stringify(entry.params) : null}::jsonb
        )
        RETURNING id::text AS id
    `);
    if (!row) throw new Error('admin_audit insert returned no row');
    return row.id;
}

/** Record the outcome of an action started with `beginAdminAudit`. Allowed once per row. */
export async function completeAdminAudit(
    id: string,
    result: Record<string, unknown>,
): Promise<void> {
    await getSql()`
        UPDATE admin_audit
        SET result = ${JSON.stringify(result)}::jsonb
        WHERE id = ${id}::bigint
    `;
}

/**
 * Newest first, keyset-paged on `id`.
 *
 * The cursor is the last id of the previous page. `id` is a bigserial, so it
 * orders the same way `created_at` does for rows this service wrote, and unlike
 * a timestamp it cannot tie.
 */
export async function listAdminAudit(opts: {
    cursor?: string | null;
    limit: number;
}): Promise<{ items: AdminAuditEntry[]; nextCursor: string | null }> {
    const sql = getSql();
    // One extra row tells us whether there is a next page without a count.
    const take = opts.limit + 1;
    // Not `parseRows`: a drifted row is skipped below, not allowed to fail the page.
    const rows: unknown[] = opts.cursor
        ? await sql`
            SELECT id::text AS id, actor_did, action, target_type, target_id, reason,
                   request_id, params, result, created_at
            FROM admin_audit
            WHERE id < ${opts.cursor}::bigint
            ORDER BY id DESC
            LIMIT ${take}
        `
        : await sql`
            SELECT id::text AS id, actor_did, action, target_type, target_id, reason,
                   request_id, params, result, created_at
            FROM admin_audit
            ORDER BY id DESC
            LIMIT ${take}
        `;

    const page = rows.slice(0, opts.limit);
    const items: AdminAuditEntry[] = [];
    for (const raw of page) {
        const rowParse = AuditRowSchema.safeParse(raw);
        if (!rowParse.success) {
            logger.error({ err: rowParse.error }, '[admin-audit] row failed validation');
            continue;
        }
        const row = rowParse.data;
        const parsed = AdminAuditEntrySchema.safeParse({
            id: row.id,
            actorDid: row.actor_did,
            action: row.action,
            targetType: row.target_type,
            targetId: row.target_id,
            reason: row.reason,
            requestId: row.request_id,
            params: row.params,
            result: row.result,
            createdAt: row.created_at.toISOString(),
        });
        if (parsed.success) {
            items.push(parsed.data);
        } else {
            // Same posture as the rest of this directory: a drifted row is
            // logged and skipped rather than taking the whole screen down.
            logger.error({ err: parsed.error, id: row.id }, '[admin-audit] row failed validation');
        }
    }

    // The cursor comes from the last row read, valid or not, so a skipped row
    // never stalls paging. `id` is the primary key; it is always there.
    const last = page[page.length - 1];
    const lastId = last === undefined ? null : z.object({ id: z.string() }).parse(last).id;
    return { items, nextCursor: rows.length > opts.limit ? lastId : null };
}
