import { deleteExpiredRefreshTokens } from '../adapters/outbound/postgres/refresh-tokens.js';
import {
    deleteExpiredHandoffCodes,
    deleteExpiredOAuthStates,
} from '../adapters/outbound/postgres/atproto-oauth-store.js';
import { deleteExpiredRateLimits } from '../adapters/outbound/postgres/rate-limit-store.js';
import { deleteExpiredPendingUploads } from '../adapters/outbound/postgres/pending-upload-store.js';
import { deleteExpiredIdempotencyKeys } from '../adapters/outbound/postgres/idempotency-store.js';
import { isNeonConfigured } from './neon.js';
import { logger } from './logger.js';

/**
 * Garbage-collect the expired rows in Wave 3's TTL'd tables.
 *
 * ## Why this exists at all
 *
 * Firestore had TTL policies: you name a field and the platform deletes the
 * document, eventually. Postgres has no equivalent, so the deletes have to be
 * written and scheduled. `specs/future/cloudflare-migration.md` § 11 calls a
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
 * `atproto_oauth_sessions` has no TTL. Those are long-lived DPoP sessions that
 * the OAuth client refreshes on demand, and a row leaves when the user
 * disconnects their identity. Adding it here "for symmetry" would sign every
 * Bluesky user out on a schedule. The absence is the feature.
 *
 * The other three TTL'd stores in § 5 — `pending_uploads`, `idempotency_keys`
 * and `rate_limits` — **are** here as of Phase 4. That contradicts what this
 * comment said when Wave 3 wrote it, and the reason is ordering rather than a
 * change of mind: Workers KV and Durable Objects are workerd primitives, the
 * BFF is on Cloud Run until Phase D, and the clean break that makes Phase D
 * possible needs all three off Firebase first. See `migrations/0006`.
 *
 * `rate_limits` sweeps on `expires_at` and never on `reset_at`. A window that
 * has closed is *reusable* — the next request through that key restarts it in
 * place — so collecting on the window would delete live rows and add a write
 * for nothing.
 *
 * ## Scheduling
 *
 * Triggered by `POST /api/v1/system/ttl/sweep`, the same shape as the
 * enrichment sweep — a system-auth route driven by Cloud Scheduler. **When the
 * BFF becomes a Worker (Phase D) this should move to a Cron Trigger**, which is
 * what § 11 actually asks for and what Cloud Run cannot offer. The endpoint is
 * the portable half; only the trigger changes.
 */

export interface TtlSweepResult {
    refreshTokens: number;
    oauthStates: number;
    handoffCodes: number;
    rateLimits: number;
    pendingUploads: number;
    idempotencyKeys: number;
    /** Tables whose delete threw. Empty on a clean pass. */
    failed: string[];
    durationMs: number;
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
        // Nothing to sweep: with no `DATABASE_URL` the service is reading
        // Firebase, whose TTL policies do their own collection. Returning zeros
        // is honest here — an error would page someone about a deployment that
        // is working as configured.
        logger.debug('[ttl-sweep] DATABASE_URL is unset — nothing to sweep');
        return {
            refreshTokens: 0,
            oauthStates: 0,
            handoffCodes: 0,
            rateLimits: 0,
            pendingUploads: 0,
            idempotencyKeys: 0,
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
    const rateLimits = await sweep('rate_limits', deleteExpiredRateLimits);
    const pendingUploads = await sweep('pending_uploads', deleteExpiredPendingUploads);
    const idempotencyKeys = await sweep('idempotency_keys', deleteExpiredIdempotencyKeys);

    const result: TtlSweepResult = {
        refreshTokens,
        oauthStates,
        handoffCodes,
        rateLimits,
        pendingUploads,
        idempotencyKeys,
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
