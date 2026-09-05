import { Hono } from 'hono';
import { z } from 'zod';
import { requireSystemAuth } from '../../../middleware/system-auth.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { runEnrichmentSweep } from '../../../lib/enrichment-sweep.js';
import { logger } from '../../../lib/logger.js';

/**
 * `POST /api/v1/system/enrichment/sweep` — the reply-enrichment reconciliation
 * sweep's trigger (tech-debt #8, archived to
 * `docs/archive/tech-debt-resolved-2026H1.md`), driven by Cloud Scheduler.
 *
 * ## Why a route and not a scheduled Cloud Function
 *
 * The scoring logic lives in this service (it is text-in/text-out and needs the
 * BFF's Antiphony client + Firestore bindings). A scheduled function would put
 * the trigger in `functions/` and the logic here, splitting one job across two
 * deployables and dragging in Architecture Drift #1. The BFF is Cloud Run and
 * `requireSystemAuth()` already fronts a dozen `/system/*` routes, so this adds
 * a schedule, not an architecture.
 *
 * ## No rate limit, deliberately
 *
 * Every other `/system/*` route carries a `rateLimit(...)`, so its absence here
 * is a decision, not an oversight. The callers are Cloud Scheduler (a fixed,
 * low-frequency cadence we control) and an operator draining a backlog by hand.
 * Rate-limiting the sweep would mean *silently skipping reconciliation passes* —
 * turning the mechanism that exists to catch dropped enrichments into another
 * thing that can drop them. Overlap is bounded by `SWEEP_BATCH_SIZE` and
 * `SWEEP_CONCURRENCY` instead, and `runReplyEnrichment` is idempotent, so a
 * doubled-up pass is wasteful rather than harmful.
 *
 * ## Response
 *
 * Returns the pass's counts (`examined` / `scored` / `stillPending` / … /
 * `durationMs`). Scheduler only reads the status code, but the body is what an
 * operator reads when tuning the interval, and what tells you whether the
 * pipeline is actually moving — `examined: 100, scored: 0` every pass is the
 * shape of a stuck pipeline, and it should be visible without a log dive.
 */

const app = new Hono();

/**
 * `limit` and `concurrency` are operator escape hatches for a manual drain, not
 * part of the scheduled call. Bounded well above the defaults but well below
 * anything that would outlive the Cloud Run request timeout.
 */
const SweepBodySchema = z
    .object({
        limit: z.number().int().min(1).max(500).optional(),
        concurrency: z.number().int().min(1).max(20).optional(),
    })
    .strict();

// A scheduler, not a Worker. The BFF's own `scheduled()` handler runs the
// sweep in-process and never comes through here.
app.post('/sweep', requireSystemAuth({ callers: ['ops'] }), async (c) => {
    // Scheduler posts no body; an operator may post one. Tolerate both — an
    // absent or empty body is the normal case and must not 400.
    let raw: unknown = {};
    try {
        const text = await c.req.text();
        if (text.trim()) raw = JSON.parse(text);
    } catch {
        return c.json(errorEnvelope(c, 'Body must be valid JSON'), 400);
    }

    const parsed = SweepBodySchema.safeParse(raw);
    if (!parsed.success) {
        return c.json(errorEnvelope(c, 'Invalid sweep options'), 400);
    }

    try {
        // Pass the parsed options straight through — `runEnrichmentSweep` owns
        // the defaults. Re-applying them here would fork them, and the route's
        // copy would silently win for every real (HTTP-triggered) invocation.
        const result = await runEnrichmentSweep(parsed.data);
        return c.json({ success: true as const, data: result }, 200);
    } catch (err) {
        // A failed pass must surface as 5xx so Cloud Scheduler records the
        // failure and retries — a swallowed error here would make a broken
        // sweep indistinguishable from an idle one.
        logger.error({ err, requestId: c.get('requestId') }, '[system-enrichment] sweep failed');
        return c.json(errorEnvelope(c, 'Sweep failed'), 500);
    }
});

export { app as systemEnrichmentRoute };
