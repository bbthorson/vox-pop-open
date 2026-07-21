import { getDb, type ScreeningRow } from '@/db';
import { enqueue } from '@/sync/outbox';

/**
 * Screening service — the allowlist (spec § 6).
 *
 * Canonical home is the BFF (`ScreeningRuleRecord`, routes at
 * `/api/v1/users/me/screening`); telephony evaluates it SERVER-SIDE at call
 * time. The device keeps a cache (`screening_cache`) for display/edit, and the
 * native `CallScreeningService` hot path (Phase 2, § 2) reads this same cache
 * within its 5-second budget — so a network round-trip is never on the hot path.
 *
 * "Blocked" is expressed here as a rule with `action: 'screen'`, not a contact
 * lifecycle state (§ 3). Time-boxed exceptions are an `allow` rule with
 * `expires_at` set (§ 6); expiry is enforced at read time below.
 *
 * Reads are local (cache). Writes update the cache optimistically and enqueue an
 * outbox row for the sync engine to flush to the BFF.
 */

/** Non-expired rules from the local cache. */
export function listActive(now = Date.now()): ScreeningRow[] {
    const { rows } = getDb().executeSync(
        `SELECT * FROM screening_cache
         WHERE expires_at IS NULL OR expires_at > ?
         ORDER BY created_at DESC`,
        [now],
    );
    return (rows ?? []) as unknown as ScreeningRow[];
}

/** The allowlist decision for a number, from the local cache (Phase-2 hot path). */
export function decideFor(e164: string, now = Date.now()): 'allow' | 'screen' | null {
    const { rows } = getDb().executeSync(
        `SELECT action FROM screening_cache
         WHERE e164 = ? AND (expires_at IS NULL OR expires_at > ?)
         ORDER BY created_at DESC LIMIT 1`,
        [e164, now],
    );
    const action = rows?.[0]?.action as ScreeningRow['action'] | undefined;
    return action ?? null;
}

/**
 * Upsert a rule: apply to the local cache immediately, then queue the write for
 * the BFF. `expiresAt` set + `action: 'allow'` = a time-boxed exception (§ 6).
 */
export function upsertRule(rule: ScreeningRow): void {
    const db = getDb();
    db.executeSync(
        `INSERT INTO screening_cache (
            id, owner_id, e164, label, action, source, expires_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
            label = excluded.label,
            action = excluded.action,
            source = excluded.source,
            expires_at = excluded.expires_at,
            updated_at = excluded.updated_at`,
        [
            rule.id,
            rule.owner_id,
            rule.e164,
            rule.label,
            rule.action,
            rule.source,
            rule.expires_at,
            rule.created_at,
            rule.updated_at,
        ],
    );
    enqueue('screening', 'upsert', rule.id, rule);
}

/** Remove a rule locally and queue the delete for the BFF. */
export function removeRule(id: string): void {
    getDb().executeSync(`DELETE FROM screening_cache WHERE id = ?`, [id]);
    enqueue('screening', 'delete', id, { id });
}
