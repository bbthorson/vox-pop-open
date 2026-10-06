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

/** Every cached rule, expired ones included, newest first — the management screen's view. */
export function listAll(): ScreeningRow[] {
    const { rows } = getDb().executeSync(`SELECT * FROM screening_cache ORDER BY created_at DESC`);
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

/**
 * Make `e164` ring through (`allow`) or go to voicemail (`screen`), keeping at
 * most one rule per number.
 *
 * An existing rule is updated in place — same id, same `created_at` — rather
 * than shadowed by a newer one: the BFF would store both, and which wins at call
 * time is nobody's idea of a feature. Any expiry on the old rule is cleared, since
 * a deliberate "screen this caller" from a contact is not meant to lapse.
 */
export function setActionForNumber(
    ownerId: string,
    e164: string,
    label: string | null,
    action: ScreeningRow['action'],
    id: string,
    now = Date.now(),
): void {
    const { rows } = getDb().executeSync(
        `SELECT * FROM screening_cache WHERE e164 = ? ORDER BY created_at DESC LIMIT 1`,
        [e164],
    );
    const existing = rows?.[0] as unknown as ScreeningRow | undefined;
    upsertRule({
        id: existing?.id ?? id,
        owner_id: existing?.owner_id ?? ownerId,
        e164,
        label: label ?? existing?.label ?? null,
        action,
        source: existing?.source ?? 'manual',
        expires_at: null,
        created_at: existing?.created_at ?? now,
        updated_at: now,
    });
}

/** Remove a rule locally and queue the delete for the BFF. */
export function removeRule(id: string): void {
    getDb().executeSync(`DELETE FROM screening_cache WHERE id = ?`, [id]);
    enqueue('screening', 'delete', id, { id });
}

// ---------------------------------------------------------------------------
// Sync-engine surface — the `ScreeningStore` port in `sync/ports.ts`.
//
// These live here rather than in the engine because this module owns the
// `screening_cache` SQL; the engine owns *when* to call them and what to pass.
// ---------------------------------------------------------------------------

/**
 * Every cached rule, expired ones included — the pull's view of the cache.
 *
 * Deliberately not `listActive`: expiry is a *display* rule (a lapsed
 * time-boxed exception stops applying but the row is still the server's row),
 * and hiding those from the merge would make every pull look like the server
 * had re-created rules the device already had.
 */
export function listCachedRules(): ScreeningRow[] {
    const { rows } = getDb().executeSync(`SELECT * FROM screening_cache`);
    return (rows ?? []) as unknown as ScreeningRow[];
}

/**
 * Apply one reconciled pull. Upserts and deletes land in a single transaction
 * so the cache is never briefly missing a rule the allowlist still contains —
 * `decideFor` is on the call-screening hot path and reads it without a lock.
 */
export function applyPulledRules(
    upserts: readonly ScreeningRow[],
    deleteIds: readonly string[],
): void {
    if (upserts.length === 0 && deleteIds.length === 0) return;
    const db = getDb();
    db.executeSync('BEGIN TRANSACTION');
    try {
        for (const rule of upserts) {
            db.executeSync(
                `INSERT INTO screening_cache (
                    id, owner_id, e164, label, action, source, expires_at, created_at, updated_at
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT(id) DO UPDATE SET
                    owner_id = excluded.owner_id,
                    e164 = excluded.e164,
                    label = excluded.label,
                    action = excluded.action,
                    source = excluded.source,
                    expires_at = excluded.expires_at,
                    created_at = excluded.created_at,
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
        }
        for (const id of deleteIds) {
            db.executeSync(`DELETE FROM screening_cache WHERE id = ?`, [id]);
        }
        db.executeSync('COMMIT');
    } catch (err) {
        db.executeSync('ROLLBACK');
        throw err;
    }
}

/**
 * Move a rule created offline onto the id the server minted for it.
 *
 * `upsertRule` mints an id locally so the optimistic cache row has a primary
 * key immediately, but the BFF's `POST /users/me/screening` assigns its own.
 * Both the cache row and any outbox rows still queued against the local id have
 * to follow, or the next flush PATCHes an id the server has never heard of and
 * creates a duplicate rule.
 *
 * One transaction: a cache row re-keyed without its outbox rows (or the
 * reverse) is exactly that duplicate.
 */
export function rekeyRule(localId: string, serverId: string): void {
    if (localId === serverId) return;
    const db = getDb();
    db.executeSync('BEGIN TRANSACTION');
    try {
        db.executeSync(`UPDATE screening_cache SET id = ? WHERE id = ?`, [serverId, localId]);
        db.executeSync(
            `UPDATE outbox SET entity_id = ? WHERE entity = 'screening' AND entity_id = ?`,
            [serverId, localId],
        );
        db.executeSync('COMMIT');
    } catch (err) {
        db.executeSync('ROLLBACK');
        throw err;
    }
}
