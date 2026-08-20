import { Pool, neon, neonConfig } from '@neondatabase/serverless';
import type { NeonQueryFunction } from '@neondatabase/serverless';
import { z } from 'zod';
import {
    createPglitePool,
    createPgliteSql,
    closePglite,
    isPgliteConnectionString,
} from './pglite-driver.js';

/**
 * Neon Postgres bootstrap for the Vox Pop BFF (`@vox-pop/api`).
 *
 * This is the Postgres counterpart to `lib/firebase-admin.ts`, and deliberately
 * the same shape: a lazy, memoized bootstrap that reads its configuration from
 * the environment at *call* time and hands back a handle. Nothing here runs a
 * query, defines a table, or knows what a `users` row looks like — that is
 * Wave 1's job (`specs/future/cloudflare-migration.md` § 6), and this module
 * exists so Wave 1 has something to build against.
 *
 * ## Why this driver
 *
 * `@neondatabase/serverless`, decided in migration spec § 1. Not `pg`: the
 * serverless driver speaks HTTP (one-shot queries) and WebSocket (sessions)
 * rather than raw TCP, and raw TCP is the one thing workerd cannot open. Phase D
 * moves this service to a Worker, so a driver that only works on Node would have
 * to be swapped out again at exactly the point where the data layer is newest
 * and least trusted.
 *
 * ## Why there is no ORM
 *
 * `docs/tech-debt.md` § "No ORM — the ports ARE the portability seam"
 * (2026-08-09). The portability this migration needs already exists as the port
 * interfaces in `lib/ports/` and the bindings in `adapters/outbound/`; an ORM
 * would add a second, redundant abstraction over the same seam and put its own
 * schema DSL between us and Postgres. Adapters here write SQL.
 *
 * ## Two handles, and they are not interchangeable
 *
 * | Handle | Transport | Use it for |
 * | :-- | :-- | :-- |
 * | `getSql()` | HTTPS, one request per statement | Single statements, and non-interactive transactions via `sql.transaction([...])` |
 * | `getPool()` | WebSocket, a real session | **Interactive** transactions — where a later statement depends on an earlier statement's *result* |
 *
 * Most of § 6 is `getSql()` work. The exceptions are named there and are worth
 * knowing in advance, because picking the wrong handle is not a performance
 * mistake but a correctness one:
 *
 *  - `refresh-tokens.ts` (Wave 3) — rotation with reuse detection reads the
 *    token row, decides, then writes. That decision cannot be expressed as a
 *    pre-built statement list, so it needs `getPool()`.
 *  - `user-identity-write.ts` (Wave 4) — handle reservation, for the same
 *    reason, though a `UNIQUE` constraint does most of the work the Firestore
 *    reservation document was doing.
 *
 * `sql.transaction([...])` is genuinely transactional and genuinely cheaper (one
 * round trip), but the statements are fixed before the first one runs. When that
 * is enough, prefer it.
 *
 * ## No `ws` dependency, on purpose
 *
 * The driver's WebSocket transport needs a `WebSocket` constructor. Every guide
 * written before Node 19 says to install `ws` and assign
 * `neonConfig.webSocketConstructor`. Do not: this package declares
 * `engines.node >= 19` precisely because it picks up the **global** `WebSocket`,
 * which Cloud Run (Node 22, pinned by `engines` in package.json) and workerd both
 * provide. Adding `ws` would install a Node-only polyfill into the one service
 * we are moving off Node, which is the opposite of the point. The assertion in
 * `assertWebSocketAvailable()` below is what turns that assumption into a loud
 * failure instead of a confusing connect timeout.
 *
 * ## The connection string is a secret
 *
 * `DATABASE_URL` carries the password. It is set the same way
 * `SYSTEM_AUTH_TOKEN` is — Secret Manager for Cloud Run, `wrangler secret put`
 * for the Worker — and there is deliberately **no `.env` scaffold in this repo**
 * for it. The root `.gitignore` blocks `.env*` behind an explicit allow-list, so
 * a committed template is either invisible to git or becomes a real leak the
 * first time someone "fixes" the ignore rule. For local development, export it
 * in your shell against a Neon branch database; see `docs/local-dev.md`.
 */

/**
 * Neon connection strings are ordinary Postgres URIs. We validate the shape and
 * nothing else — the host, database name and credentials are Neon's to define,
 * and a wrong-but-well-formed value has to fail at connect time regardless.
 *
 * The point of validating at all is to convert the two mistakes that produce
 * genuinely baffling errors into a clear one at startup: a value that is empty
 * because the secret did not mount, and a value that is a bare hostname or a
 * `psql` invocation someone pasted out of the Neon console.
 */
const ConnectionStringSchema = z
    .string()
    .trim()
    .min(1, 'DATABASE_URL is set but empty')
    .refine(
        (value) =>
            value.startsWith('postgres://') ||
            value.startsWith('postgresql://') ||
            value.startsWith('pglite://'),
        'DATABASE_URL must be a postgres://, postgresql:// or pglite:// URI',
    );

/**
 * `pglite://` is the local-development scheme, added when the Firebase adapters
 * were deleted and `npm run dev:stack` lost the datastore it ran on. It selects
 * an in-process Postgres (`lib/pglite-driver.ts`) instead of Neon, so a laptop
 * needs no account, no branch, and no network.
 *
 * It is a scheme rather than a separate flag for the reason stated at length in
 * `lib/ports/bindings.ts`: a second variable can disagree with this one, and
 * every state where they disagree is a broken deployment. One variable, one
 * meaning — this is where the data lives.
 */

/** Thrown when a Postgres handle is requested and the service is not configured for one. */
export class NeonNotConfiguredError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'NeonNotConfiguredError';
    }
}

/**
 * Read and validate `DATABASE_URL`.
 *
 * Read at call time, never at module scope. This matters more than it looks:
 * every route in the BFF pulls in this module's graph, so a module-scope throw
 * on a missing `DATABASE_URL` would take the entire service down on boot — and
 * for the whole of Phase C the correct state for most deployments is *not
 * configured yet*. `lib/firebase-admin.ts` is lazy for the same reason, and
 * `middleware/system-auth.ts` reads its secret inside the handler.
 */
function readConnectionString(): string {
    const raw = process.env.DATABASE_URL;
    if (raw === undefined) {
        throw new NeonNotConfiguredError(
            'DATABASE_URL is not set. The Postgres adapters need it (Secret Manager on Cloud Run, ' +
                '`wrangler secret put DATABASE_URL` on Workers). See lib/neon.ts.',
        );
    }

    const parsed = ConnectionStringSchema.safeParse(raw);
    if (!parsed.success) {
        // Report the failure, never the value — this string contains a password,
        // and Zod's default error would quote it back into the logs.
        throw new NeonNotConfiguredError(
            `DATABASE_URL is invalid: ${parsed.error.issues.map((i) => i.message).join('; ')}`,
        );
    }
    return parsed.data;
}

/**
 * Is this service configured to talk to Postgres at all?
 *
 * It was the strangler window's switch: while Phase C ported adapters one at a
 * time, a binding could ask this and fall back to Firestore. **There is no
 * fallback any more** — the Firebase adapters are deleted, so an unconfigured
 * deployment is simply one that cannot read. What remains for is the startup
 * assertion and the scripts, which would rather say "DATABASE_URL is not set"
 * than surface a `NeonNotConfiguredError` from whichever query ran first.
 */
export function isNeonConfigured(): boolean {
    const raw = process.env.DATABASE_URL;
    return raw !== undefined && ConnectionStringSchema.safeParse(raw).success;
}

let sql: NeonQueryFunction<false, false> | undefined;

/**
 * The HTTP query handle — the default for almost everything in § 6.
 *
 * One HTTPS request per statement, no connection to hold open, which is what
 * makes it correct on a request-scoped runtime where a pool would be per-isolate
 * and mostly idle. Tagged-template usage parameterizes rather than interpolates:
 *
 * ```ts
 * const rows = await getSql()`SELECT uid FROM users WHERE uid = ${uid}`;
 * ```
 *
 * `${uid}` becomes `$1`. It is not string interpolation and cannot be made into
 * an injection by a hostile `uid`. Building a query by concatenating into the
 * template literal defeats that, so don't.
 */
export function getSql(): NeonQueryFunction<false, false> {
    if (sql) return sql;
    const connectionString = readConnectionString();
    sql = isPgliteConnectionString(connectionString)
        ? createPgliteSql(connectionString)
        : neon(connectionString);
    return sql;
}

let pool: Pool | undefined;

/**
 * The WebSocket pool handle — for interactive transactions only.
 *
 * Prefer `getSql()`. Reach for this when a transaction's later statements depend
 * on an earlier statement's results, which `sql.transaction([...])` cannot
 * express. Callers must release what they check out:
 *
 * ```ts
 * const client = await getPool().connect();
 * try {
 *     await client.query('BEGIN');
 *     // …
 *     await client.query('COMMIT');
 * } catch (e) {
 *     await client.query('ROLLBACK');
 *     throw e;
 * } finally {
 *     client.release();
 * }
 * ```
 *
 * Point `DATABASE_URL` at Neon's **pooled** endpoint (the `-pooler` host) for
 * this. The unpooled endpoint caps connections far lower and will exhaust under
 * ordinary concurrency.
 */
export function getPool(): Pool {
    if (pool) return pool;
    const connectionString = readConnectionString();
    if (isPgliteConnectionString(connectionString)) {
        // No WebSocket assertion: PGlite is in-process and opens no socket.
        pool = createPglitePool(connectionString);
        return pool;
    }
    assertWebSocketAvailable();
    pool = new Pool({ connectionString });
    return pool;
}

/**
 * Fail loudly if the runtime has no global `WebSocket`.
 *
 * Without this the driver's failure mode is a connect that hangs and then times
 * out, which reads like a network or credentials problem and sends you to the
 * Neon console instead of to the runtime. The fix is never `npm i ws` — see the
 * module comment; it is a Node older than 19, which `engines` already forbids.
 */
function assertWebSocketAvailable(): void {
    if (typeof globalThis.WebSocket === 'undefined' && neonConfig.webSocketConstructor === undefined) {
        throw new NeonNotConfiguredError(
            'No global WebSocket, so the Neon pool cannot connect. This service requires Node >= 19 ' +
                '(see engines in package.json) or a WebSocket-providing runtime such as workerd.',
        );
    }
}

/**
 * Close the pool. For graceful shutdown and for test teardown — an open pool
 * holds the event loop and hangs vitest after the suite passes.
 *
 * `getSql()` needs no counterpart: it holds no connection.
 */
export async function closeNeonPool(): Promise<void> {
    // PGlite holds the event loop open whether or not a "pool" was ever asked
    // for — `getSql()` alone boots an instance — so it is closed unconditionally
    // rather than behind the pool check below.
    await closePglite();

    if (!pool) return;
    const closing = pool;
    pool = undefined;
    await closing.end();
}

/**
 * Drop the memoized handles so the next call re-reads `DATABASE_URL`.
 *
 * Tests only. The memoization above is what makes a changed env var invisible
 * mid-process, which is correct in production and useless in a suite that varies
 * the configuration case by case.
 */
export function resetNeonForTests(): void {
    sql = undefined;
    pool = undefined;
}
