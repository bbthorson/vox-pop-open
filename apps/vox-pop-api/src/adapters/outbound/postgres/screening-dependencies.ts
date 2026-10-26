import { randomUUID } from 'node:crypto';
import { ScreeningRuleRecordSchema, type ScreeningRuleRecord } from 'shared/types/records';
import type { ScreeningRuleDependencies } from '@vox-pop/hosted/ports/screening-dependencies';
import { z } from 'zod';
import { getSql } from '../../../lib/neon.js';
import { sqlDate } from '../../../lib/sql-rows.js';
import { logger } from '../../../lib/logger.js';

/**
 * Postgres `ScreeningRuleDependencies` binding — the Postgres half of
 * `adapters/outbound/firebase/screening-dependencies.ts`.
 *
 * Firestore kept these at `users/{uid}/private_data/screening/rules/{ruleId}`.
 * The intermediate `private_data/screening` document was pure path plumbing and
 * disappears, exactly as `specs/future/cloudflare-migration.md` § 5 predicted;
 * what it was doing — scoping rules to a user — is now the `owner_id` column.
 *
 * **Every method filters on `owner_id`, including `getRule` and `deleteRule`.**
 * Firestore got that scoping for free from the document path. Here it has to be
 * written, and it is the difference between "read a rule" and "read anyone's
 * rule if you can guess an id". `id` being the primary key makes the `owner_id`
 * predicate look redundant; it is not.
 *
 * Pure data CRUD — no telephony coupling. Evaluation (ring-through vs. async)
 * is a Phase-2 capture-all concern in apps/telephony.
 */

/** The stored row, before it is turned back into a record. */
const RuleRowSchema = z.object({
    id: z.string(),
    owner_id: z.string(),
    e164: z.string(),
    label: z.string().nullable(),
    action: z.string(),
    source: z.string(),
    expires_at: sqlDate.nullable(),
    created_at: sqlDate,
});

/**
 * Validate a row into a record, or `null` with a log line.
 *
 * Same tolerance as the Firebase binding: a row that fails the schema reads as
 * absent rather than throwing, so one corrupt rule cannot take out the whole
 * list. The logging is what keeps that from being silent.
 */
function parseRuleRow(raw: unknown): ScreeningRuleRecord | null {
    const rowParse = RuleRowSchema.safeParse(raw);
    if (!rowParse.success) {
        logger.error({ issues: rowParse.error.format() }, '[screening-deps] screening rule row failed validation');
        return null;
    }
    const row = rowParse.data;
    const parsed = ScreeningRuleRecordSchema.safeParse({
        id: row.id,
        ownerId: row.owner_id,
        e164: row.e164,
        label: row.label,
        action: row.action,
        source: row.source,
        expiresAt: row.expires_at,
        createdAt: row.created_at,
    });
    if (!parsed.success) {
        logger.error(
            { rowId: row.id, issues: parsed.error.format() },
            '[screening-deps] schema validation failed for screening rule',
        );
        return null;
    }
    return parsed.data;
}

export const postgresScreeningDependencies: ScreeningRuleDependencies = {
    async listRules(uid: string): Promise<ScreeningRuleRecord[]> {
        if (!uid || !uid.trim()) return [];

        const rows: unknown[] = await getSql()`
            SELECT id, owner_id, e164, label, action, source, expires_at, created_at
            FROM screening_rules
            WHERE owner_id = ${uid}
            ORDER BY created_at DESC
        `;

        return rows.map(parseRuleRow).filter((r): r is ScreeningRuleRecord => r !== null);
    },

    async getRule(uid: string, ruleId: string): Promise<ScreeningRuleRecord | null> {
        const rows: unknown[] = await getSql()`
            SELECT id, owner_id, e164, label, action, source, expires_at, created_at
            FROM screening_rules
            WHERE owner_id = ${uid} AND id = ${ruleId}
        `;
        const row = rows[0];
        return row ? parseRuleRow(row) : null;
    },

    /**
     * Persist a fully-formed rule (the service stamps id / ownerId / createdAt).
     *
     * `owner_id` comes from `uid`, not from `rule.ownerId`. The Firestore path
     * decided which user's list a rule joined, and `uid` is the argument that
     * played that role; taking it from the record instead would mean a record
     * whose `ownerId` disagreed with the caller could file a rule into someone
     * else's allowlist. The service sets them equal, so this is defence against
     * a future writer, not a live bug.
     */
    async createRule(uid: string, rule: ScreeningRuleRecord): Promise<void> {
        await getSql()`
            INSERT INTO screening_rules (id, owner_id, e164, label, action, source, expires_at, created_at)
            VALUES (
                ${rule.id},
                ${uid},
                ${rule.e164},
                ${rule.label ?? null},
                ${rule.action},
                ${rule.source},
                ${rule.expiresAt ?? null},
                ${rule.createdAt}
            )
        `;
    },

    /**
     * Partial update of an existing rule.
     *
     * Same jsonb-patch shape as `connector-config-dependencies.updateConfig`,
     * and for the same reason: `label` and `expiresAt` are both nullable *and*
     * meaningfully clearable, so "absent" and "explicitly null" have to stay
     * distinguishable, which `COALESCE($n, column)` cannot do. `?` (jsonb
     * has-key) answers it per column, in one static statement with no built SQL.
     *
     * `id`, `ownerId`, `source` and `createdAt` are immutable — enforced here by
     * simply not being in the SET list, so a patch that names one is ignored
     * rather than obeyed.
     */
    async updateRule(uid: string, ruleId: string, updates: Partial<ScreeningRuleRecord>): Promise<void> {
        if (Object.keys(updates).length === 0) return;

        await getSql()`
            UPDATE screening_rules AS r
               SET e164       = CASE WHEN p.patch ? 'e164'      THEN p.patch ->> 'e164'   ELSE r.e164   END,
                   label      = CASE WHEN p.patch ? 'label'     THEN p.patch ->> 'label'  ELSE r.label  END,
                   action     = CASE WHEN p.patch ? 'action'    THEN p.patch ->> 'action' ELSE r.action END,
                   expires_at = CASE WHEN p.patch ? 'expiresAt' THEN (p.patch ->> 'expiresAt')::timestamptz ELSE r.expires_at END
              FROM (SELECT ${JSON.stringify(updates)}::jsonb AS patch) AS p
             WHERE r.owner_id = ${uid} AND r.id = ${ruleId}
        `;
    },

    async deleteRule(uid: string, ruleId: string): Promise<void> {
        await getSql()`
            DELETE FROM screening_rules
            WHERE owner_id = ${uid} AND id = ${ruleId}
        `;
    },

    now(): Date {
        return new Date();
    },

    /**
     * Generate a fresh rule id.
     *
     * The Firebase binding minted a Firestore-style 20-character id by calling
     * `.doc()` with no path — a neat trick that only exists because Firestore
     * offers it. A UUID is the equivalent here: ids are opaque to every caller,
     * appear in URLs (`DELETE /screening/rules/:id`) and nowhere else, and are
     * never parsed. Existing Firestore-minted ids stay valid — the column is
     * `text`, not `uuid`, precisely so the backfill does not have to re-key.
     */
    newId(): string {
        return randomUUID();
    },
};
