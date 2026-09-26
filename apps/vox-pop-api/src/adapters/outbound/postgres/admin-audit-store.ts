import { AdminAuditEntrySchema, type AdminAuditEntry } from 'shared/api-codecs';
import { getSql } from '../../../lib/neon.js';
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

type AuditRow = {
    id: string;
    actor_did: string;
    action: string;
    target_type: string;
    target_id: string;
    reason: string;
    request_id: string;
    params: Record<string, unknown> | null;
    result: Record<string, unknown> | null;
    created_at: Date | string;
};

/** Insert the row for an action about to run. Throws on failure — callers must not act then. */
export async function beginAdminAudit(entry: AdminAuditStart): Promise<string> {
    const [row] = (await getSql()`
        INSERT INTO admin_audit
            (actor_did, action, target_type, target_id, reason, request_id, params)
        VALUES (
            ${entry.actorDid}, ${entry.action}, ${entry.targetType}, ${entry.targetId},
            ${entry.reason}, ${entry.requestId},
            ${entry.params ? JSON.stringify(entry.params) : null}::jsonb
        )
        RETURNING id::text AS id
    `) as { id: string }[];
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
    const rows = (opts.cursor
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
        `) as AuditRow[];

    const page = rows.slice(0, opts.limit);
    const items: AdminAuditEntry[] = [];
    for (const row of page) {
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
            createdAt: new Date(row.created_at).toISOString(),
        });
        if (parsed.success) {
            items.push(parsed.data);
        } else {
            // Same posture as the rest of this directory: a drifted row is
            // logged and skipped rather than taking the whole screen down.
            logger.error({ err: parsed.error, id: row.id }, '[admin-audit] row failed validation');
        }
    }

    const last = page[page.length - 1];
    return { items, nextCursor: rows.length > opts.limit && last ? last.id : null };
}
