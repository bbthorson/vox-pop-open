import { open, type DB } from '@op-engineering/op-sqlite';
import { DB_NAME, MIGRATIONS, SCHEMA_VERSION } from './schema';

/**
 * op-sqlite database handle + migration runner (spec § 4).
 *
 * A single connection is opened lazily and reused for the app lifetime. op-sqlite
 * runs on JSI (synchronous, off the bridge), so the handle is cheap to keep and
 * fast enough for the FTS-backed contact search on the hot path.
 *
 * Migrations use SQLite's `PRAGMA user_version` as the applied-version marker:
 * on open we apply every migration whose `version` exceeds the stored value,
 * each in its own transaction that also bumps `user_version` so the version and
 * the tables commit atomically. Append-only — never edit a shipped migration
 * (see schema.ts).
 *
 * All DB access here uses op-sqlite's SYNCHRONOUS `executeSync` (JSI, off the
 * bridge). The async `execute`/`transaction` return Promises — destructuring
 * `{ rows }` off them would read `undefined`, and an un-awaited `transaction`
 * would race the `user_version` bump ahead of the table creation.
 */

let _db: DB | null = null;

/** Open (once) and return the shared DB handle. Runs migrations on first open. */
export function getDb(): DB {
    if (_db) return _db;
    _db = open({ name: DB_NAME });
    runMigrations(_db);
    return _db;
}

/** Apply any migrations newer than the DB's stored `user_version`. */
function runMigrations(db: DB): void {
    const { rows } = db.executeSync('PRAGMA user_version');
    const current = Number(rows?.[0]?.user_version ?? 0);
    if (current >= SCHEMA_VERSION) return;

    for (const migration of MIGRATIONS) {
        if (migration.version <= current) continue;
        db.executeSync('BEGIN TRANSACTION');
        try {
            for (const stmt of migration.statements) {
                db.executeSync(stmt);
            }
            // PRAGMA can't be parameterized; version is an integer literal we
            // control. Bumped INSIDE the transaction so the version marker and the
            // tables it describes commit together — a crash mid-migration rolls
            // both back rather than stranding a bumped version over absent tables.
            db.executeSync(`PRAGMA user_version = ${migration.version}`);
            db.executeSync('COMMIT');
        } catch (err) {
            db.executeSync('ROLLBACK');
            throw err;
        }
    }
}

/** Close the handle (tests / logout teardown). Next getDb() reopens + migrates. */
export function closeDb(): void {
    if (_db) {
        _db.close();
        _db = null;
    }
}
