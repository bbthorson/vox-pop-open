/**
 * Ties the local database to one account.
 *
 * ## Why this exists
 *
 * Every per-account table on this device was written as if only one person
 * would ever sign in to it. `inbox_cache` has no owner column and is
 * merge-only (see `services/inbox.ts`), and sign-out cleared the session and
 * nothing else. So the next account to sign in on the same phone was shown
 * the previous account's cached voicemails, contacts and notes, and the
 * `outbox` would flush the previous account's queued edits under the new
 * account's token. That is the cause of "signing in as a real handle showed
 * `devtester`'s data" (docs/tech-debt.md § Local dev identity vs. seed data),
 * and it is not a dev-only bug.
 *
 * ## The rule
 *
 * The device remembers which uid its local data belongs to. When a session
 * starts for a different uid, every per-account table is emptied before that
 * session becomes visible to anything that reads or syncs. Signing out keeps
 * the data, so the same person signing back in loses nothing, including
 * outbox writes that never flushed and notes that live only on this device.
 *
 * An install with data but no recorded owner (one that predates this file) is
 * adopted by the first uid it sees rather than wiped: the data is far more
 * likely to be that person's than anyone else's, and a wipe would throw away
 * local-only notes. A phone already showing someone else's data needs a
 * reinstall once.
 *
 * Kept free of the op-sqlite import so it can be tested against a fake.
 */

/** The slice of op-sqlite's handle this module needs. */
export interface SyncExecutor {
    executeSync(sql: string, params?: unknown[]): { rows?: Record<string, unknown>[] };
}

/** `app_flags` key holding the uid the local data belongs to. */
export const LOCAL_DATA_OWNER_KEY = 'account:local-data-owner';

/**
 * Every table holding one account's data.
 *
 * Not `app_flags`: its keys are per-uid already (`onboarding-flags.ts`), and it
 * holds the owner marker itself. A new per-account table must be added here,
 * which `account-scope.test.ts` checks against the migrations.
 */
export const ACCOUNT_SCOPED_TABLES = [
    'outbox',
    'inbox_cache',
    'screening_cache',
    'crm_enrichment_mirror',
    'contacts_fts',
    'contacts',
] as const;

export type ClaimResult = 'unchanged' | 'adopted' | 'wiped';

/**
 * Make the local data belong to `uid`, emptying it first if it belongs to
 * someone else. Runs in one transaction, so a failure leaves the previous
 * account's data and owner marker together rather than half of each.
 */
export function claimLocalData(db: SyncExecutor, uid: string): ClaimResult {
    const { rows } = db.executeSync(`SELECT value FROM app_flags WHERE key = ? LIMIT 1`, [
        LOCAL_DATA_OWNER_KEY,
    ]);
    const owner = rows?.[0]?.value;
    if (owner === uid) return 'unchanged';

    const wipe = typeof owner === 'string' && owner.length > 0;
    db.executeSync('BEGIN TRANSACTION');
    try {
        if (wipe) {
            for (const table of ACCOUNT_SCOPED_TABLES) db.executeSync(`DELETE FROM ${table}`);
        }
        db.executeSync(
            `INSERT INTO app_flags (key, value, updated_at) VALUES (?, ?, ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
            [LOCAL_DATA_OWNER_KEY, uid, Date.now()],
        );
        db.executeSync('COMMIT');
    } catch (err) {
        db.executeSync('ROLLBACK');
        throw err;
    }
    return wipe ? 'wiped' : 'adopted';
}
