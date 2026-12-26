/**
 * Vox Pop BFF (`@vox-pop/api`) — Cloudflare Workers entry point.
 *
 * Phase D of `specs/future/cloudflare-migration.md`, and the last service to
 * make the move. The sibling [`index.ts`](./index.ts) is the Node entry, kept
 * as the rollback path while this Worker soaked. **Every rollback target named
 * here is now gone** — apps/web's App Hosting backend (2026-08-15) and
 * telephony's Cloud Run service (2026-08-19) were both decommissioned — so
 * `index.ts` serves local dev, and rolling this back means `wrangler rollback`.
 *
 * The two entries differ only in how the app gets its socket. Everything below
 * `app()` — routes, middleware, ports, bindings — is shared verbatim and
 * runtime-agnostic. There is no workerd-specific branch anywhere in this
 * service except the logger's `browser` block, which exists to preserve JSON
 * output rather than to change behaviour.
 *
 * ## Why this was hard, and what made it easy
 *
 * `firebase-admin` is the one dependency that does not run on workerd, and for
 * most of this project's life it was reachable from every route. Removing it
 * was Phase C's whole exit condition, and with it gone this file is four lines.
 *
 * What remains all works here already, and none of it by luck:
 *
 *   - **Hono** is runtime-agnostic by design.
 *   - **`@neondatabase/serverless`** speaks HTTP and WebSocket rather than raw
 *     TCP, which is the one thing workerd cannot open. It was chosen for this
 *     in § 1, before any adapter was written.
 *   - **`jose`** is WebCrypto-based, so session verification and the FCM
 *     service-account assertion both work untouched.
 *   - **`aws4fetch`** signs R2 requests with WebCrypto and ships a `worker`
 *     export condition.
 *   - **Twilio Verify** (`lib/twilio-verify.ts`) calls `verify.twilio.com`
 *     directly over native `fetch()` rather than pulling the `twilio` / `axios`
 *     SDK into the Worker bundle.
 *
 * ## Why there is no `env` plumbing
 *
 * Workers hands bindings to the fetch handler as `env`, not as `process.env`,
 * which normally forces every `process.env.X` read in a ported service to be
 * rewritten. Not here: with `nodejs_compat` and a `compatibility_date` on or
 * after 2025-04-01, Workers auto-populates `process.env` from vars and secrets
 * — and it does so *before module evaluation*, which matters because this
 * service reads the environment at module scope in several places
 * (`lib/ports/bindings.ts` selects its blob stores at import).
 *
 * That is also why the boot assertions in `index.ts` are NOT repeated here.
 * They throw at module scope, and a Worker that throws at module scope fails
 * every request with no useful signal rather than failing a deploy. The
 * equivalent guard on this path is the `/health` sha assertion in
 * `.github/workflows/deploy-bff-worker.yml`, plus the fact that a missing
 * `DATABASE_URL` or R2 credential now throws loudly from
 * `selectStagedAudioStore` on the first request that needs one.
 *
 * ## Two entry points, not one — and `scheduled` carries two jobs
 *
 * `fetch` is the obvious one. `scheduled` is the one that was nearly missed:
 * the BFF has a **second** caller that is not a client at all — a 10-minute
 * reconciliation sweep that re-attempts replies stuck at `aiStatus: 'pending'`.
 * On Cloud Run that was a Cloud Scheduler job POSTing to
 * `/api/v1/system/enrichment/sweep`, which is invisible from the code: nothing
 * in the repo referenced the schedule, and the route looks like any other
 * system endpoint.
 *
 * That matters more than its size suggests. The create-seam trigger sees
 * `pending` almost every time, so **without the sweep essentially nothing gets
 * scored** — and it fails silently, because it is background work with no user
 * waiting on it. Porting only `fetch` and deleting the Cloud Run service would
 * have stopped enrichment with nothing to say so.
 *
 * It is a Cron Trigger here rather than a repointed Cloud Scheduler job because
 * the point of the migration is to stop depending on Google, and a scheduler
 * left behind in GCP is the whole dependency for the sake of one cron line.
 *
 * The **TTL sweep** is the one that actually was missed. Same shape, same
 * Cloud Scheduler origin, and it did not get a cron line — so `runTtlSweep`
 * shipped with no caller and the TTL'd tables grew without bound until the
 * launch audit. `scheduled` now takes its controller and dispatches on which
 * cron fired; see the handler.
 *
 * ## Bindings
 *
 * None. Postgres is reached over HTTPS (Neon), R2 over its S3 API, Antiphony
 * and FCM over HTTPS. Config is vars + secrets only — see `wrangler.jsonc`, and
 * `lib/r2.ts` for why the S3 API was chosen over an R2 binding.
 */

import { app as createApp } from './app.js';
import { SWEEP_BATCH_SIZE, runEnrichmentSweep } from './lib/enrichment-sweep.js';
import {
    bindEnrichmentPendingFlag,
    clearEnrichmentPending,
    markEnrichmentPending,
    mayHaveEnrichmentPending,
} from './lib/enrichment-pending-flag.js';
import { runTtlSweep } from './lib/ttl-sweep.js';
import { drainAllOrgGroupWriteQueues } from './lib/atmosphere-groups/queue.js';
import { runPushReceiptSweep } from './lib/push-receipt-sweep.js';
import { runReportReminder } from './lib/report-alerts.js';
import { runAtprotoGraphRefreshSweep } from './lib/atproto-follow-graph.js';
import { logger } from './lib/logger.js';
import { bindWorkersAi } from './lib/workers-ai.js';
import { withMcpOAuth, type McpExecutionContext } from './adapters/inbound/mcp/oauth.js';

const app = createApp();

const mcpWrapped = withMcpOAuth({
    fetch(request: Request, env: Record<string, unknown>, ctx: McpExecutionContext) {
        bindWorkersAi(env);
        return app.fetch(request, env, ctx as Parameters<typeof app.fetch>[2]);
    },
});

/**
 * Which cron fired. Typed structurally rather than by importing
 * `@cloudflare/workers-types`: `cron` is the only field either branch reads,
 * and this file is the entire surface that touches the runtime's shapes.
 */
interface ScheduledController {
    cron: string;
}

/** Kept in step with `wrangler.jsonc` § triggers — see the note there. */
const ENRICHMENT_CRON = '*/30 * * * *';
const TTL_CRON = '7 * * * *';

/**
 * One sweep pass, keeping the KV marker in step with what it leaves behind.
 *
 * Cleared BEFORE the query and set again if work remains, so a reply enqueued
 * while the pass runs keeps its own mark. A pass that throws counts as work
 * remaining.
 */
async function runPendingEnrichment(): Promise<void> {
    await clearEnrichmentPending();
    try {
        const result = await runEnrichmentSweep();
        const workRemains =
            result.stillPending > 0 ||
            result.errors > 0 ||
            result.notConfigured > 0 ||
            // A full batch may have more behind it.
            result.examined >= SWEEP_BATCH_SIZE;
        if (workRemains) await markEnrichmentPending();
        logger.info({ ...result }, '[cron] enrichment sweep complete');
    } catch (err) {
        await markEnrichmentPending();
        logger.error({ err }, '[cron] enrichment sweep failed');
    }
}

export default {
    /**
     * `env` is read for Workers AI (`lib/workers-ai.ts`) and, when bound,
     * `OAUTH_KV` for the MCP OAuth 2.1 provider (`adapters/inbound/mcp/oauth.ts`).
     * Without `OAUTH_KV`, `withMcpOAuth` is a no-op pass-through.
     */
    fetch(request: Request, env?: unknown, ctx?: unknown) {
        bindEnrichmentPendingFlag(env);
        return mcpWrapped.fetch(
            request,
            (env ?? {}) as Record<string, unknown>,
            ctx as McpExecutionContext,
        );
    },

    /**
     * The scheduled work. Schedules live in `wrangler.jsonc`'s `triggers`.
     *
     * **The frequent cron is gated, the hourly one is not.** The enrichment
     * cron reads a KV marker first and leaves the database alone when nothing
     * is pending (`lib/enrichment-pending-flag.ts`). The hourly cron runs the
     * sweep after its own passes regardless.
     *
     * **Two crons, dispatched on `controller.cron`.** This handler took no
     * argument and ran the enrichment sweep unconditionally, which meant a
     * second trigger could not be added without silently running the wrong
     * work — and, more to the point, meant `runTtlSweep` had no caller at all.
     * Cloud Scheduler used to POST it at `/system/ttl/sweep`; no scheduler
     * survived the move to Workers, and `wrangler.jsonc` had one cron line. So
     * from Phase D until the launch audit nothing collected expired rows and
     * `rate_limits`, `refresh_tokens`, `idempotency_keys` and `pending_uploads`
     * grew without bound. It could not have been noticed from behaviour: every
     * read re-checks the clock, so an uncollected row is never *used* — the
     * property that makes the sweep safe to be late is the one that makes it
     * invisible when it never runs.
     *
     * An unrecognised cron runs the enrichment sweep. That is the fallback
     * rather than a throw because enrichment is the one whose absence is felt
     * by users, and because a schedule edited in `wrangler.jsonc` without
     * touching the constants above should degrade to "runs the important one
     * twice" rather than to "runs nothing".
     *
     * Both call their sweep function directly rather than issuing a request to
     * our own `/system/*` route. A self-request would need a system-auth secret
     * purely to authenticate to itself, and the point of that gate is to keep
     * *outside* callers out — the cron is already inside.
     *
     * Awaited, not `waitUntil`-ed: a scheduled invocation that returns before
     * its work completes can be torn down mid-pass, and the sweep is the thing
     * that must actually finish. Errors are caught and logged rather than
     * thrown, because an uncaught throw here is recorded by Cloudflare but says
     * nothing about which pass failed or how far it got.
     */
    async scheduled(controller: ScheduledController, env?: unknown): Promise<void> {
        bindWorkersAi(env);
        bindEnrichmentPendingFlag(env);
        if (controller?.cron === TTL_CRON) {
            try {
                const result = await runTtlSweep();
                logger.info({ ...result }, '[cron] TTL sweep complete');
            } catch (err) {
                logger.error({ err }, '[cron] TTL sweep failed');
            }
            // Same hourly slot, separate pass: Expo receipts are ready ~15
            // minutes after a send and kept 24 hours, so hourly is plenty
            // (`lib/push-receipt-sweep.ts`).
            try {
                const result = await runPushReceiptSweep();
                logger.info({ ...result }, '[cron] push receipt sweep complete');
            } catch (err) {
                logger.error({ err }, '[cron] push receipt sweep failed');
            }
            // The operators' daily open-reports reminder. Runs every hour and
            // sends in one of them (`lib/report-alerts.ts`).
            try {
                const result = await runReportReminder();
                if (result.sent) logger.info({ ...result }, '[cron] report reminder sent');
            } catch (err) {
                logger.error({ err }, '[cron] report reminder failed');
            }
            // Refresh stale AT Protocol follow-graph and profile cache entries
            // read within the last 7 days (`lib/atproto-follow-graph.ts`).
            try {
                const result = await runAtprotoGraphRefreshSweep();
                if (result.relationshipsRefreshed > 0 || result.profilesRefreshed > 0) {
                    logger.info({ ...result }, '[cron] atproto graph refresh complete');
                }
            } catch (err) {
                logger.error({ err }, '[cron] atproto graph refresh failed');
            }
            // Replies a group host hasn't got yet, or still has to give up
            // (`lib/atmosphere-groups/queue.ts`).
            try {
                const result = await drainAllOrgGroupWriteQueues();
                if (result.orgs > 0) logger.info({ ...result }, '[cron] group write queues drained');
            } catch (err) {
                logger.error({ err }, '[cron] group write queue drain failed');
            }
            // The backstop for the KV marker: the database is awake for the
            // passes above, so look for pending replies whatever the marker says.
            // Last, so it also sees anything the queue drain just enqueued.
            await runPendingEnrichment();
            return;
        }

        if (controller?.cron !== undefined && controller.cron !== ENRICHMENT_CRON) {
            logger.warn(
                { cron: controller.cron },
                '[cron] unrecognised schedule — running the enrichment sweep',
            );
        }

        // Nothing marked pending: return without touching the database, so it
        // can stay suspended.
        if (!(await mayHaveEnrichmentPending())) {
            logger.debug('[cron] no replies awaiting enrichment; skipping the sweep');
            return;
        }
        await runPendingEnrichment();
    },
};
