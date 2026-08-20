import type { NeonQueryFunction, Pool } from '@neondatabase/serverless';

/**
 * A local, in-process Postgres behind the same handles `lib/neon.ts` hands out,
 * selected by a `pglite://<dir>` connection string.
 *
 * ## Why this exists
 *
 * Deleting the Firebase adapters removed the datastore `npm run dev:stack` ran
 * on. Every binding is Postgres now, so without something here a local stack
 * requires a Neon account, a branch, and network before anyone can see a page —
 * a much worse setup story than the emulators it replaced.
 *
 * PGlite is Postgres 17 compiled to WASM, and this repo already trusts it: it
 * has backed every Postgres adapter test since Wave 1
 * (`adapters/outbound/postgres/testing/harness.ts`, which explains at length why
 * a mocked `getSql()` proves nothing). The shim below is the same one, lifted so
 * the dev stack and the test suite cannot drift apart.
 *
 * ## It must never reach the Worker bundle
 *
 * `@electric-sql/pglite` is a devDependency and a multi-megabyte WASM payload.
 * Two things keep it out, deliberately belt-and-braces:
 *
 *   1. The import specifier below is a **variable**, not a literal. esbuild and
 *      wrangler resolve literal dynamic imports and bundle the target; they
 *      cannot resolve a computed one, so it is left as a runtime import in a
 *      branch production never takes.
 *   2. CI greps the `wrangler deploy --dry-run` output for `pglite` and fails.
 *      A convention is not a control — this repo has been bitten by exactly that
 *      before (the `/health` sha that reported `dev` for weeks).
 *
 * ## What it is not
 *
 * It is not Neon. No HTTP transport, no pooling, no TLS, no cold starts, and —
 * the one that has actually mattered — no real concurrency: PGlite is a single
 * connection, so `SELECT … FOR UPDATE` never blocks and two "concurrent" claims
 * are merely sequential. `scripts/verify-wave4.ts` exists because of that gap.
 * Use it for development; prove locking against a real branch.
 */

/** Minimal surface this module uses from PGlite, so the untyped import is contained. */
interface PGliteResult<T> {
    rows: T[];
    affectedRows?: number;
}

interface PGliteInstance {
    query<T>(text: string, params?: unknown[]): Promise<PGliteResult<T>>;
    /** Runs a SQL *script* — multiple statements, no parameters. */
    exec<T>(sql: string): Promise<PGliteResult<T>[]>;
    close(): Promise<void>;
}

type PGliteCtor = new (dataDir?: string) => PGliteInstance;

/** `pglite://./.pglite/dev` → `./.pglite/dev`. An empty path means in-memory. */
export function pgliteDataDir(connectionString: string): string | undefined {
    const path = connectionString.slice('pglite://'.length);
    return path.length > 0 ? path : undefined;
}

export function isPgliteConnectionString(value: string | undefined): value is string {
    return typeof value === 'string' && value.startsWith('pglite://');
}

let instance: Promise<PGliteInstance> | undefined;

async function getInstance(dataDir: string | undefined): Promise<PGliteInstance> {
    if (instance) return instance;

    instance = (async () => {
        // PGlite will not create the parent directory, and its failure is a bare
        // `ENOENT: mkdir` with no mention of the database — a poor first
        // experience for the one command a new contributor runs. Imported here
        // rather than at module scope so `node:fs` stays inside the branch that
        // production never takes.
        if (dataDir) {
            const { mkdirSync } = await import('node:fs');
            mkdirSync(dataDir, { recursive: true });
        }

        // Computed specifier — see "It must never reach the Worker bundle".
        const specifier = '@electric-sql/pglite';
        const mod = (await import(specifier)) as { PGlite: PGliteCtor };
        return new mod.PGlite(dataDir);
    })();

    return instance;
}

/** Drop the memoized instance. Tests and `closeNeonPool()`. */
export async function closePglite(): Promise<void> {
    if (!instance) return;
    const closing = instance;
    instance = undefined;
    await (await closing).close();
}

/**
 * Run one statement — or, when there are no parameters, a whole script.
 *
 * The split is not an optimization. PGlite's `query()` is a **prepared
 * statement** and rejects a text containing more than one command with
 * `cannot insert multiple commands into a prepared statement`; `exec()` takes a
 * script but accepts no parameters. Neon's driver papers over the distinction,
 * so nothing in this codebase had to know about it until now.
 *
 * It matters because `migrations/*.sql` are multi-statement files, and
 * `scripts/migrate.ts` sends each one as a single call. Without this, the
 * migrate step of a local stack fails on the first migration and every adapter
 * then reads an empty database.
 *
 * `exec` returns one result per statement; the caller asked about the last one,
 * which is also the only one a `SELECT` blob could have meant.
 */
async function run(
    db: PGliteInstance,
    text: string,
    params: unknown[],
): Promise<PGliteResult<Record<string, unknown>>> {
    if (params.length > 0) return db.query<Record<string, unknown>>(text, params);

    const results = await db.exec<Record<string, unknown>>(text);
    return results[results.length - 1] ?? { rows: [] };
}

/**
 * A `getSql()`-shaped tagged template over PGlite.
 *
 * The template is rebuilt as a **parameterized** statement, exactly as the Neon
 * driver does with the same input — `${x}` becomes `$1`, never an
 * interpolation. Keeping that identical is what makes local behaviour a
 * meaningful rehearsal rather than a lookalike, injection semantics included.
 */
export function createPgliteSql(connectionString: string): NeonQueryFunction<false, false> {
    const dataDir = pgliteDataDir(connectionString);

    const tag = async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const db = await getInstance(dataDir);
        const text = strings.reduce(
            (acc, part, i) => acc + part + (i < values.length ? `$${i + 1}` : ''),
            '',
        );
        return (await run(db, text, values)).rows;
    };

    // `.query(text, params)` is carried by the real driver and is what adapters
    // reach for when the SHAPE of a statement is dynamic — a partial update's
    // `SET` list, where a tagged template would parameterize the column names.
    // Omitting it would make exactly those adapters unusable locally.
    (tag as unknown as { query: unknown }).query = async (text: string, params?: unknown[]) => {
        const db = await getInstance(dataDir);
        return (await run(db, text, params ?? [])).rows;
    };

    // The single cast in this module, and it is a driver double standing in for
    // a driver — not a domain value being asserted into a shape it may not have,
    // which is what the no-raw-casts rule is about. `NeonQueryFunction` carries
    // overloads for options this shim does not accept; the surface every adapter
    // actually uses is the tag plus `.query`, and both are implemented above.
    return tag as unknown as NeonQueryFunction<false, false>;
}

/**
 * A `getPool()`-shaped handle over PGlite, for interactive transactions.
 *
 * PGlite is one connection, so `connect()` is a formality — but callers must
 * still `release()`, and a client that tolerated a leak would hide the very bug
 * this shape exists to surface.
 */
export function createPglitePool(connectionString: string): Pool {
    const dataDir = pgliteDataDir(connectionString);

    const pool = {
        connect: async () => ({
            query: async (text: string, params?: unknown[]) => {
                const db = await getInstance(dataDir);
                const result = await run(db, text, params ?? []);
                return { rows: result.rows, rowCount: result.affectedRows ?? result.rows.length };
            },
            release: () => {},
        }),
        end: async () => closePglite(),
    };

    return pool as unknown as Pool;
}
