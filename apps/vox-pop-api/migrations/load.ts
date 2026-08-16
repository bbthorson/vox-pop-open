import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Reads the `.sql` files sitting beside this one.
 *
 * Two consumers, and having exactly two is the point:
 *
 *  - `scripts/migrate.ts`, which applies them to Neon.
 *  - `src/adapters/outbound/postgres/testing/pg-harness.ts`, which applies the
 *    same files to an in-process Postgres for the adapter tests.
 *
 * The tests therefore run against **the schema that ships**, not against a
 * hand-maintained fixture that agrees with it until someone edits one and not
 * the other. That is the whole reason this is a module rather than ten lines
 * inlined into the runner.
 *
 * Not part of the deployed bundle — `esbuild.config.mjs` builds `src/`, and
 * nothing under `src/` imports this. Migrations are an operator action
 * (`npm run migrate -w @vox-pop/api`), not something the service does to itself
 * on boot: a service that migrates at startup migrates once per cold start, and
 * on Cloud Run that means concurrently.
 */

const MIGRATIONS_DIR = dirname(fileURLToPath(import.meta.url));

export interface Migration {
    /** `0001_wave1_leaf_adapters.sql` — the primary key in `schema_migrations`. */
    filename: string;
    sql: string;
    /** sha256 of `sql`, so an edit to an already-applied file is caught. */
    checksum: string;
}

/**
 * Every migration, in lexicographic filename order.
 *
 * Ordering is by zero-padded numeric prefix, which is why the prefix is
 * `0001` and not `1`: `10` sorts before `2` otherwise, and the failure would be
 * a migration silently applied out of order rather than an error.
 */
export function loadMigrations(): Migration[] {
    return readdirSync(MIGRATIONS_DIR)
        .filter((f) => f.endsWith('.sql'))
        .sort()
        .map((filename) => {
            const sql = readFileSync(join(MIGRATIONS_DIR, filename), 'utf8');
            return {
                filename,
                sql,
                checksum: createHash('sha256').update(sql).digest('hex'),
            };
        });
}
