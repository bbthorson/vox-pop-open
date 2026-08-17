import { getPool, closeNeonPool, isNeonConfigured } from '../src/lib/neon.js';
import { loadMigrations } from '../migrations/load.js';

/**
 * Apply pending migrations to whatever `DATABASE_URL` points at.
 *
 * ```bash
 * npm run migrate:prod -w @vox-pop/api -- --dry-run    # against the deployed database
 * npm run migrate:prod -w @vox-pop/api
 * npm run migrate:prod -w @vox-pop/api -- --until 0004 # stop after that file
 *
 * DATABASE_URL='postgresql://…' npm run migrate -w @vox-pop/api   # against your own branch
 * ```
 *
 * ## `--until`, and the one thing that needs it
 *
 * A migration that adds a **constraint** can only be applied to a database whose
 * data already satisfies it, and the data arrives by backfill — which runs
 * between two migrations rather than before them. Wave 4 is the first to hit
 * this: `0004` creates the identity tables, the backfill fills them, and `0005`
 * adds the eleven foreign keys every earlier migration deferred. Applying both
 * in one pass would fail `0005` against any database already carrying Wave 1–3
 * rows, which is every database that matters.
 *
 * So the run can be stopped at a filename prefix. Nothing about the ledger
 * changes: the remaining files stay pending and a later run picks them up. This
 * is deliberately *not* a per-environment config — it is an argument, typed at
 * the moment the operator knows why.
 *
 * `migrate:prod` reads the connection string out of Secret Manager itself.
 * That is not a convenience: a connection string typed on a command line is one
 * that ends up in shell history, in scrollback, and in the `npm error` line that
 * echoes the failed command back — which is exactly how the Neon password got
 * exposed and had to be rotated on 2026-08-16. The value should never be a thing
 * a human handles.
 *
 * ## Why this and not a migration tool
 *
 * Same reasoning as the no-ORM decision (`docs/tech-debt.md`, 2026-08-09) and
 * the same as `feedback_prefer_simple_over_ci`: this repo runs migrations rarely
 * and by hand. A tool would bring a config file, a DSL, and a second opinion
 * about what a migration is, in exchange for solving a problem — coordinating
 * many migrations across many developers — that a solo repo does not have.
 * What it actually needs is: apply files in order, once, and refuse to be
 * confused about which have run. That is the eighty lines below.
 *
 * ## What it guarantees
 *
 *  - **Ordering.** Lexicographic by filename; see `migrations/load.ts`.
 *  - **Once.** `schema_migrations` records every applied file.
 *  - **Atomicity per file.** Each migration runs inside its own transaction,
 *    with its `schema_migrations` row inserted in the same transaction, so a
 *    file cannot be half-applied and cannot be recorded without having applied.
 *    Postgres has transactional DDL; this is the payoff.
 *  - **Immutability.** Editing a file that has already run is a hard error, not
 *    a no-op. The checksum is what turns "I tweaked 0001 and it didn't take"
 *    from a mystery into a message.
 *
 * It deliberately does NOT support down-migrations. § 12's rollback story for
 * Phase C is to point the bindings back at Firebase (a code revert), not to
 * unwind the schema — and a `DROP TABLE` that runs from a script is a footgun
 * far larger than the convenience it buys.
 */

/** `pg` raises this when the connection is fine but the statement is not. */
function describe(err: unknown): string {
    if (err && typeof err === 'object' && 'message' in err) {
        const { message, position } = err as { message?: string; position?: string };
        return position ? `${message} (at character ${position})` : String(message);
    }
    return String(err);
}

async function main(): Promise<void> {
    const dryRun = process.argv.includes('--dry-run');

    // `--until 0004` — apply through the last file whose name starts with the
    // given prefix, then stop. Matched on the filename prefix rather than an
    // exact name so the caller types the number, not the whole slug.
    const untilAt = process.argv.indexOf('--until');
    const until = untilAt === -1 ? null : process.argv[untilAt + 1];
    if (untilAt !== -1 && !until) {
        console.error('--until needs a filename prefix, e.g. `--until 0004`.');
        process.exitCode = 1;
        return;
    }

    if (!isNeonConfigured()) {
        // Checked up front rather than letting `getPool()` throw mid-loop, so
        // the common mistake (forgetting to export the secret) reads as
        // configuration rather than as a failed migration.
        console.error(
            'DATABASE_URL is not set or is not a postgres:// URI.\n' +
                'Export it against the Neon branch you mean to migrate — see lib/neon.ts.',
        );
        process.exitCode = 1;
        return;
    }

    const migrations = loadMigrations();
    if (migrations.length === 0) {
        console.log('No migration files found.');
        return;
    }

    const pool = getPool();
    const client = await pool.connect();
    try {
        // The ledger bootstraps itself. It is not one of the numbered
        // migrations because it is what makes numbered migrations possible.
        await client.query(`
            CREATE TABLE IF NOT EXISTS schema_migrations (
                filename   text PRIMARY KEY,
                checksum   text        NOT NULL,
                applied_at timestamptz NOT NULL DEFAULT now()
            )
        `);

        const { rows } = await client.query<{ filename: string; checksum: string }>(
            'SELECT filename, checksum FROM schema_migrations',
        );
        const applied = new Map(rows.map((r) => [r.filename, r.checksum]));

        let pending = [];
        for (const migration of migrations) {
            const previous = applied.get(migration.filename);
            if (previous === undefined) {
                pending.push(migration);
            } else if (previous !== migration.checksum) {
                // Loud, and before anything is applied — a drifted earlier file
                // usually means the database is not the shape the later files
                // assume, so applying them on top would compound it.
                throw new Error(
                    `${migration.filename} has changed since it was applied ` +
                        `(recorded ${previous.slice(0, 12)}…, file is ${migration.checksum.slice(0, 12)}…). ` +
                        'Migrations are immutable once applied — add a new file instead.',
                );
            }
        }

        if (until) {
            // The drift check above deliberately ran over *every* migration, not
            // just the ones about to be applied: a drifted earlier file usually
            // means the database is not the shape the later ones assume, and
            // that is worth hearing whether or not this run reaches them.
            const cut = pending.findIndex((m) => m.filename.startsWith(until));
            if (cut === -1) {
                const held = pending.map((m) => m.filename).join(', ') || 'none';
                console.error(`No pending migration starts with '${until}'. Pending: ${held}.`);
                process.exitCode = 1;
                return;
            }
            const held = pending.slice(cut + 1);
            pending = pending.slice(0, cut + 1);
            if (held.length > 0) {
                console.log(`Stopping after ${until}; holding back ${held.length}:`);
                for (const m of held) console.log(`  ${m.filename}`);
            }
        }

        if (pending.length === 0) {
            console.log(`Up to date — ${applied.size} migration(s) already applied.`);
            return;
        }

        if (dryRun) {
            console.log(`${pending.length} pending migration(s):`);
            for (const m of pending) console.log(`  ${m.filename}`);
            return;
        }

        for (const migration of pending) {
            process.stdout.write(`applying ${migration.filename} … `);
            await client.query('BEGIN');
            try {
                // No parameters, so this goes over the simple query protocol
                // and a file may contain many statements — which is what lets a
                // migration be readable SQL rather than a JS array of strings.
                await client.query(migration.sql);
                await client.query(
                    'INSERT INTO schema_migrations (filename, checksum) VALUES ($1, $2)',
                    [migration.filename, migration.checksum],
                );
                await client.query('COMMIT');
                console.log('ok');
            } catch (err) {
                await client.query('ROLLBACK');
                console.log('FAILED');
                throw new Error(`${migration.filename}: ${describe(err)}`, { cause: err });
            }
        }

        console.log(`Applied ${pending.length} migration(s).`);
    } finally {
        client.release();
        // Without this the pool holds the event loop open and the script hangs
        // after printing its success line.
        await closeNeonPool();
    }
}

main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
});
