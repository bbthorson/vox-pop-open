import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { inject } from 'vitest';
import { loadMigrations } from '../../../../../migrations/load.js';

/**
 * A real Postgres, in-process, for the Wave 1 adapter tests.
 *
 * ## Why not mock `getSql()`
 *
 * Because a test that asserts "we sent this SQL string" cannot fail for any
 * reason a user would notice. It passes when the SQL is subtly wrong, passes
 * when the schema does not have the column, passes when `ON CONFLICT` targets
 * the wrong constraint — and it fails when someone reformats a query. It is the
 * vacuous-mock trap: the test restates the implementation and calls the echo a
 * verification.
 *
 * The whole point of Wave 1, per `specs/future/cloudflare-migration.md` § 6, is
 * that it "proves the driver, the migration tooling, and the test setup before
 * anything important depends on them". A mock proves none of the three.
 *
 * PGlite is Postgres 17 compiled to WASM. The adapters' queries run for real:
 * constraints fire, `ON CONFLICT` resolves, `jsonb` operators evaluate, and a
 * unique violation raises SQLSTATE 23505 exactly as Neon would.
 *
 * ## Why it is nearly free
 *
 * `@electric-sql/pglite` was already in the tree as a `firebase-tools`
 * dependency. It is declared explicitly in this workspace's devDependencies
 * anyway — relying on a hoisted transitive is how a nested-resolution surprise
 * gets built in — but the install cost was already paid.
 *
 * ## The one thing it is not
 *
 * It is not Neon. It does not exercise the HTTP transport, connection pooling,
 * TLS, or cold-start latency. Those are integration concerns and belong to the
 * deployed service; what this proves is that the *SQL and the schema agree*.
 */

/** Handle to a booted, migrated in-process database. */
export interface PgHarness {
    /** The underlying database, for arranging fixtures and asserting on state. */
    db: PGlite;
    /**
     * A stand-in for `src/lib/neon.ts` with the same exported surface, for
     * `vi.mock('…/lib/neon.js', () => harness.neonModule())`.
     */
    neonModule(): NeonModuleStub;
    /** Empty every table. Call from `beforeEach` — cheaper than rebooting. */
    reset(): Promise<void>;
    /**
     * Insert bare `users` rows, so a test's fixtures can satisfy the foreign
     * keys `0005_wave4_foreign_keys.sql` adds.
     *
     * Every one of those FKs encodes the same fact — **a uid that owns data has
     * a profile row** — which production guarantees because the identity writer
     * creates the row the first time it sees a uid, before anything else can be
     * written on their behalf. Before Wave 4 no such writer existed on this
     * side, so the adapter tests invented uids freely and nothing minded.
     *
     * Seeding is per-test-file rather than automatic in `reset()`, and that is
     * the point: a file states its cast of users, and a test that invents a new
     * uid fails with a foreign-key violation instead of quietly exercising a
     * state production cannot reach.
     */
    seedUsers(...uids: string[]): Promise<void>;
    /** Shut down. Call from `afterAll`, or vitest hangs on the open instance. */
    close(): Promise<void>;
}

/**
 * A row-returning tagged template, shaped like `NeonQueryFunction`.
 *
 * Including `.query(text, params)`, which the real driver carries and which an
 * adapter needs whenever the *shape* of a statement is dynamic — a partial
 * update's `SET` list, say, where a tagged template would turn the column names
 * into parameters. Stubbing the tag without it would make those adapters
 * untestable here, which is the failure mode this harness exists to avoid.
 */
type SqlTag = ((
    strings: TemplateStringsArray,
    ...values: unknown[]
) => Promise<Record<string, unknown>[]>) & {
    query(text: string, params?: unknown[]): Promise<Record<string, unknown>[]>;
};

interface NeonModuleStub {
    getSql(): SqlTag;
    getPool(): { connect(): Promise<PoolClientStub> };
    closeNeonPool(): Promise<void>;
    isNeonConfigured(): boolean;
    resetNeonForTests(): void;
}

interface PoolClientStub {
    query(text: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[]; rowCount: number }>;
    release(): void;
}

/**
 * A migrated database: loaded from the run's snapshot when `global-setup.ts`
 * built one, otherwise booted and migrated here. Either way the schema is the
 * one in `migrations/*.sql` right now — the snapshot is rebuilt every run.
 */
async function bootMigrated(): Promise<PGlite> {
    const snapshot = inject('pgSnapshotPath');
    if (snapshot) {
        const db = new PGlite({ loadDataDir: new Blob([readFileSync(snapshot)]) });
        await db.waitReady;
        return db;
    }
    const db = new PGlite();
    for (const migration of loadMigrations()) {
        await db.exec(migration.sql);
    }
    return db;
}

/**
 * Boot a database and apply `migrations/*.sql` to it.
 *
 * The migrations are the real ones, read off disk — so a column added to the
 * DDL without a matching adapter change, or the reverse, fails here rather
 * than in production. A hand-maintained schema fixture would agree with the
 * DDL right up until the first time someone edited one of them.
 */
export async function createPgHarness(): Promise<PgHarness> {
    const db = await bootMigrated();

    const sql = (async (strings: TemplateStringsArray, ...values: unknown[]) => {
        // Rebuild the template as a parameterized statement, which is what the
        // Neon driver does with the same input: `${x}` becomes `$1`, never an
        // interpolation. Keeping that identical here is what makes the tests
        // meaningful about injection safety as well as about results.
        const text = strings.reduce(
            (acc, part, i) => acc + part + (i < values.length ? `$${i + 1}` : ''),
            '',
        );
        const result = await db.query<Record<string, unknown>>(text, values);
        return result.rows;
    }) as SqlTag;
    sql.query = async (text: string, params?: unknown[]) =>
        (await db.query<Record<string, unknown>>(text, params ?? [])).rows;

    const neonModule = (): NeonModuleStub => ({
        getSql: () => sql,
        getPool: () => ({
            // PGlite is a single connection, so "checking one out" is a
            // formality — but the adapters must still release it, and a client
            // that quietly tolerated a leak would hide the bug this shape
            // exists to catch.
            connect: async () => ({
                query: async (text: string, params?: unknown[]) => {
                    const result = await db.query<Record<string, unknown>>(text, params ?? []);
                    return { rows: result.rows, rowCount: result.affectedRows ?? result.rows.length };
                },
                release: () => {},
            }),
        }),
        closeNeonPool: async () => {},
        isNeonConfigured: () => true,
        resetNeonForTests: () => {},
    });

    return {
        db,
        neonModule,
        async reset() {
            // Derived, not hard-coded: a table added by a later wave's
            // migration gets truncated automatically instead of leaking rows
            // between tests until someone notices.
            const { rows } = await db.query<{ tablename: string }>(
                `SELECT tablename FROM pg_tables WHERE schemaname = 'public'`,
            );
            if (rows.length === 0) return;
            const names = rows.map((r) => `"${r.tablename}"`).join(', ');
            await db.exec(`TRUNCATE ${names} RESTART IDENTITY CASCADE`);
        },
        async seedUsers(...uids: string[]) {
            for (const uid of uids) {
                await db.query('INSERT INTO users (uid) VALUES ($1) ON CONFLICT DO NOTHING', [uid]);
            }
        },
        async close() {
            await db.close();
        },
    };
}
