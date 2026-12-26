import { deleteExpiredRefreshTokens } from '../adapters/outbound/postgres/refresh-tokens.js';
import {
    deleteExpiredHandoffCodes,
    deleteExpiredOAuthStates,
    deleteExpiredResponderHandoffs,
} from '../adapters/outbound/postgres/atproto-oauth-store.js';
import { deleteExpiredRateLimits } from '../adapters/outbound/postgres/rate-limit-store.js';
import { deleteExpiredPendingUploads } from '../adapters/outbound/postgres/pending-upload-store.js';
import { deleteExpiredIdempotencyKeys } from '../adapters/outbound/postgres/idempotency-store.js';
import { isNeonConfigured } from './neon.js';
import { deleteExpiredPrivatePrompts } from './private-prompts.js';
import { stagedAudioStore } from './ports/bindings.js';
import { logger } from './logger.js';

/**
 * Garbage-collect the expired rows in Wave 3's TTL'd tables.
 *
 * ## Why this exists at all
 *
 * Postgres has no TTL policies — no way to name a field and have the platform
 * delete the row, eventually — so the deletes have to be written and scheduled. `specs/future/cloudflare-migration.md` § 11 calls a
 * silently-unbounded session table this migration's quietest failure mode and
 * requires the sweep to ship in the same change as the table — which is why
 * this landed with `migrations/0003` rather than after it.
 *
 * ## It is housekeeping, never correctness
 *
 * Every read in those adapters re-checks the clock, so an expired row can never
 * be *used* regardless of when — or whether — this runs. That ordering is
 * deliberate and must survive future changes: a sweep that is late, wedged, or
 * never scheduled costs disk, not safety. It is also why this is allowed to be
 * best-effort per table (see below) rather than transactional across them.
 *
 * ## What is deliberately NOT swept
 *
 * `atproto_oauth_sessions` used to be the exception here: long-lived sessions
 * a sweep must never collect. Sign-in keeps no OAuth session since 2026-11-22,
 * and migration 0019 dropped the table.
 *
 * The other three TTL'd stores in § 5 — `pending_uploads`, `idempotency_keys`
 * and `rate_limits` — **are** here as of Phase 4. That contradicts what this
 * comment said when Wave 3 wrote it, and the reason is ordering rather than a
 * change of mind: Workers KV and Durable Objects are workerd primitives, and
 * all three stores had to land somewhere before the BFF became a Worker, so
 * they landed in Postgres. See `migrations/0006`.
 *
 * `rate_limits` sweeps on `expires_at` and never on `reset_at`. A window that
 * has closed is *reusable* — the next request through that key restarts it in
 * place — so collecting on the window would delete live rows and add a write
 * for nothing.
 *
 * ## Scheduling
 *
 * A **Cron Trigger** on the Worker (`wrangler.jsonc` § triggers, hourly at :07),
 * dispatched by `worker.ts`'s `scheduled` handler alongside the enrichment
 * sweep. `POST /api/v1/system/ttl/sweep` remains as the manual door.
 *
 * That trigger is new, and its absence is the reason this note used to say
 * "should move to a Cron Trigger when the BFF becomes a Worker". The BFF became
 * a Worker; nothing moved. `scheduled()` took no argument and ran only the
 * enrichment sweep, `wrangler.jsonc` had one cron line, and no Cloud Scheduler
 * job survived the migration — so from Phase D until the launch audit this
 * function had **no caller at all** and `rate_limits`, `refresh_tokens`,
 * `idempotency_keys` and `pending_uploads` grew without bound. It failed
 * silently by construction: the housekeeping-never-correctness property below
 * is exactly what stops a sweep that never runs from breaking anything, which
 * is also what stops anyone noticing.
 */

interface TtlSweepResult {
    refreshTokens: number;
    oauthStates: number;
    handoffCodes: number;
    /** `atproto_responder_handoffs`: repliers' AT Protocol sign-in codes. */
    responderHandoffs: number;
    rateLimits: number;
    pendingUploads: number;
    /** Staged blobs deleted alongside their expired `pending_uploads` rows. */
    stagedObjects: number;
    idempotencyKeys: number;
    /** Private prompts nobody opened in time, deleted from Antiphony and here. */
    privatePrompts: number;
    /** Tables whose delete threw. Empty on a clean pass. */
    failed: string[];
    durationMs: number;
}

/**
 * Delete the staged blobs behind expired pending uploads, one at a time and
 * best-effort.
 *
 * Per-object rather than batched because `StagedAudioStore` has no batch delete
 * and adding one for a sweep would push a bucket concern into the port. A
 * failure is logged and skipped rather than thrown: an object we could not
 * delete this pass is retried by nothing (its row is already gone), so the
 * bucket's own lifecycle rule on `pending/` is what actually catches it — which
 * is the reason that rule exists as well as this loop rather than instead of it.
 */
async function deleteStagedObjects(paths: string[]): Promise<number> {
    let deleted = 0;
    for (const path of paths) {
        try {
            await stagedAudioStore.delete(path);
            deleted += 1;
        } catch (err) {
            logger.warn(
                { path, err },
                '[ttl-sweep] could not delete a staged object; the bucket lifecycle rule will',
            );
        }
    }
    return deleted;
}

/**
 * Run one pass.
 *
 * Each table is swept independently and a failure is recorded rather than
 * thrown. One table's problem must not stop the other two from being collected
 * — the whole point is to bound growth, and a sweep that aborts on the first
 * error bounds nothing on a bad day.
 */
export async function runTtlSweep(): Promise<TtlSweepResult> {
    const startedAt = Date.now();
    const failed: string[] = [];

    if (!isNeonConfigured()) {
        // Nothing to sweep: with no `DATABASE_URL` there is no database to
        // collect from. Returning zeros rather than an error keeps an
        // unconfigured environment from paging anyone.
        logger.debug('[ttl-sweep] DATABASE_URL is unset — nothing to sweep');
        return {
            refreshTokens: 0,
            oauthStates: 0,
            handoffCodes: 0,
            responderHandoffs: 0,
            rateLimits: 0,
            pendingUploads: 0,
            stagedObjects: 0,
            idempotencyKeys: 0,
            privatePrompts: 0,
            failed,
            durationMs: 0,
        };
    }

    async function sweep(table: string, run: () => Promise<number>): Promise<number> {
        try {
            return await run();
        } catch (err) {
            failed.push(table);
            logger.error({ table, err }, '[ttl-sweep] delete failed');
            return 0;
        }
    }

    const refreshTokens = await sweep('refresh_tokens', deleteExpiredRefreshTokens);
    const oauthStates = await sweep('atproto_oauth_states', deleteExpiredOAuthStates);
    const handoffCodes = await sweep('atproto_handoff_codes', deleteExpiredHandoffCodes);
    const responderHandoffs = await sweep(
        'atproto_responder_handoffs',
        deleteExpiredResponderHandoffs,
    );
    const rateLimits = await sweep('rate_limits', deleteExpiredRateLimits);
    const idempotencyKeys = await sweep('idempotency_keys', deleteExpiredIdempotencyKeys);

    // The only sweep that calls another service. Late is safe here too: the
    // access rule already refuses an expired prompt (`private-prompt-access.ts`).
    const privatePrompts = await sweep('private_prompts', deleteExpiredPrivatePrompts);

    // Pending uploads are two things — a row and the staged bytes it points at
    // — so this is two deletes. The row delete hands back the storage paths and
    // the objects go next; a row swept without its object is a blob that lives
    // forever, which is what happened to every recording nobody bound.
    let pendingUploads = 0;
    let orphanedObjects = 0;
    try {
        const paths = await deleteExpiredPendingUploads();
        pendingUploads = paths.length;
        orphanedObjects = await deleteStagedObjects(paths);
    } catch (err) {
        failed.push('pending_uploads');
        logger.error({ table: 'pending_uploads', err }, '[ttl-sweep] delete failed');
    }

    const result: TtlSweepResult = {
        refreshTokens,
        oauthStates,
        handoffCodes,
        responderHandoffs,
        rateLimits,
        pendingUploads,
        stagedObjects: orphanedObjects,
        idempotencyKeys,
        privatePrompts,
        failed,
        durationMs: Date.now() - startedAt,
    };

    // Logged at warn when anything failed so a persistently-broken sweep is
    // visible without anyone watching the response body of a scheduled POST.
    if (failed.length > 0) {
        logger.warn(result, '[ttl-sweep] pass completed with failures');
    } else {
        logger.info(result, '[ttl-sweep] pass complete');
    }

    return result;
}
