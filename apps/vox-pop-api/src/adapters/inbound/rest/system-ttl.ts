import { Hono } from 'hono';
import { requireSystemAuth } from '../../../middleware/system-auth.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { runTtlSweep } from '../../../lib/ttl-sweep.js';
import { logger } from '../../../lib/logger.js';

/**
 * `POST /api/v1/system/ttl/sweep` — garbage-collect expired rows in Wave 3's
 * TTL'd tables, driven by Cloud Scheduler.
 *
 * The same shape as `system-enrichment.ts`, deliberately: a system-auth route
 * over logic that lives in `lib/`, so the trigger is a schedule rather than an
 * architecture. See `lib/ttl-sweep.ts` for what is swept and what is
 * pointedly not.
 *
 * ## Why a route rather than a Cron Trigger, for now
 *
 * A Cron Trigger is what § 11 actually asks for, and it is what this should
 * become — but Cron Triggers are a Workers feature and the BFF is still on
 * Cloud Run. **Phase D should replace the scheduler with a Cron Trigger
 * pointing at `runTtlSweep()` directly**; the endpoint is the portable half and
 * only the trigger changes. Until then this is the same mechanism the
 * enrichment sweep already runs on, which is a schedule this repo knows how to
 * operate.
 *
 * ## No body, and no rate limit
 *
 * Unlike the enrichment sweep there are no operator knobs: the sweep deletes
 * what has expired, and "how much" is not a meaningful dial. Any body is
 * ignored rather than rejected, so a scheduler that posts `{}` and one that
 * posts nothing both work.
 *
 * No `rateLimit(...)`, matching the enrichment sweep and for the same reason:
 * the caller is a fixed low-frequency schedule we control, and rate-limiting
 * this would mean *silently skipping collection passes* — turning the mechanism
 * that bounds table growth into another thing that can fail to bound it.
 */

const app = new Hono();

// As with the enrichment sweep: an operator or scheduler, never a Worker.
app.post('/sweep', requireSystemAuth({ callers: ['ops'] }), async (c) => {
    try {
        const result = await runTtlSweep();

        // A pass where some tables failed is reported as 500 even though the
        // others were collected. Cloud Scheduler's only signal is the status
        // code, and a partial sweep that reports 200 is a sweep that quietly
        // stops bounding one table — exactly the failure § 11 is about. The
        // body still carries the per-table counts for whoever looks.
        if (result.failed.length > 0) {
            logger.error(
                { result, requestId: c.get('requestId') },
                '[system-ttl] sweep completed with failures',
            );
            return c.json(errorEnvelope(c, 'Sweep completed with failures'), 500);
        }

        return c.json({ success: true as const, data: result }, 200);
    } catch (err) {
        logger.error({ err, requestId: c.get('requestId') }, '[system-ttl] sweep failed');
        return c.json(errorEnvelope(c, 'Sweep failed'), 500);
    }
});

export { app as systemTtlRoute };
