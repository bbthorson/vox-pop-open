import type { Context } from 'hono';
import type { AdminOverview, AdminUpstreamHealth } from 'shared/api-codecs';
import type { TenantStats } from 'shared/types/stats';
import type { ReplyEnrichmentPipelineCounts } from '@vox-pop/hosted/ports/reply-app-enrichment-dependencies';
import { antiphonyBaseUrl } from './antiphony-client.js';
import { antiphonyStubEnabled } from './antiphony-stub.js';
import { getSql } from './neon.js';
import { logger } from './logger.js';
import { countOpenReports, replyAppEnrichmentService } from './ports/bindings.js';
import { getTenantStats } from './tenant-stats.js';

/**
 * The admin console's Overview screen, composed
 * (`specs/admin-dashboard.md` § 6.1).
 *
 * Three bands: **upstream health** (is anything on fire?), **the enrichment
 * pipeline** (is the one thing that rots silently still moving?), and
 * **volume** — Antiphony's tenancy-wide counts from
 * `dev.antiphony.tenant.getStats` (§ 6.6), beside the app layer's own reply
 * count, so the two can be seen to agree or not. Only the reply count has an
 * app-layer twin: a prompt count from `prompt_app_state` is an undercount
 * (§ 6.5), and there is no tenancy-wide user read worth adding for a tile.
 *
 * ## Every band degrades on its own
 *
 * This is the design constraint, not a nicety. An Antiphony timeout must render
 * a red dot, **not a 500 for the whole screen** — a console that goes blank
 * during an incident is blank exactly when it is needed. So each probe below is
 * wrapped, each failure becomes a value rather than a throw, and the handler has
 * no error path to speak of.
 *
 * Same posture as `users-channels.ts`, which degrades one channel rather than
 * 500-ing the aggregate. The pattern is worth naming because the temptation to
 * `Promise.all` a set of reads and let one rejection take the response is
 * strong, and wrong, every time.
 *
 * ## Two upstreams, because there are only two
 *
 * Antiphony and Neon. There is no store *choice* to report: `getSql()` is the
 * one database this service talks to, so the health dot can name it outright.
 */

/** How long a health probe may take before it counts as down. */
const PROBE_TIMEOUT_MS = 2_000;

/** A `pending` record untouched for this long is stuck, not merely queued. */
const STUCK_AFTER_MS = 60 * 60 * 1000;

/** The window the "scored recently" tile reports over. */
const SCORED_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * How long the pipeline band may take before it renders as unavailable.
 *
 * Longer than {@link PROBE_TIMEOUT_MS} on purpose: a health probe is one
 * trivial read and should be fast or dead, while this is five aggregate
 * counters over `reply_enrichments` and is legitimately slower on a large
 * backlog. Killing it on the probe's budget would report "unavailable" for a
 * database that is merely busy — and busy is exactly the state an operator
 * opens this screen to look at.
 */
const PIPELINE_TIMEOUT_MS = 8_000;

/**
 * How long the volume band waits on Antiphony's stats before rendering as
 * unavailable. Under the XRPC caller's own 5s budget, so a slow upstream costs
 * the screen at most this; the call itself keeps running and, if it lands,
 * fills the cache for the next load (`tenant-stats.ts`).
 */
const STATS_TIMEOUT_MS = 3_000;

/**
 * Run `work` with a deadline, returning a rejected promise if it overruns.
 *
 * ## Why a race and not just an `AbortSignal`
 *
 * `fetch` honors a signal, and aborting a real socket is strictly better than
 * abandoning it — so the signal is passed through where there is one. But **the
 * Neon driver does not take one**, so a signal alone would let a hung query
 * hang this handler indefinitely, and "the overview never responds" is a worse
 * outage than any red dot it could have shown.
 *
 * A raced-out call leaks its underlying operation, which resolves later into
 * nothing. That is the correct trade for a health check: we are reporting on an
 * upstream that is already misbehaving, and holding the response open to be
 * tidy about it defeats the point.
 */
async function withDeadline<T>(
    label: string,
    timeoutMs: number,
    work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
    const controller = new AbortController();

    // `ReturnType<typeof setTimeout>`, not `NodeJS.Timeout`: this service runs
    // on workerd, where setTimeout returns a number.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
            controller.abort();
            reject(new Error(`${label} timed out after ${timeoutMs}ms`));
        }, timeoutMs);
    });

    try {
        return await Promise.race([work(controller.signal), deadline]);
    } finally {
        // Always cleared, including on success — an uncleared timer keeps the
        // event loop alive and delays teardown by up to the timeout.
        clearTimeout(timer);
    }
}

/**
 * Run a probe, and turn *any* outcome into a health reading.
 *
 * The latency is recorded for failures too. A probe that fails at 2000ms
 * (timeout) and one that fails at 4ms (connection refused) describe very
 * different incidents, and the number is the cheapest way to tell them apart
 * from the screen instead of from the logs.
 */
async function probe(
    name: string,
    run: (signal: AbortSignal) => Promise<void>,
): Promise<AdminUpstreamHealth> {
    const startedAt = Date.now();

    try {
        await withDeadline(`${name} probe`, PROBE_TIMEOUT_MS, run);
        return { ok: true, latencyMs: Date.now() - startedAt };
    } catch (err) {
        const latencyMs = Date.now() - startedAt;
        logger.warn({ err, probe: name, latencyMs }, '[admin/overview] upstream probe failed');
        return {
            ok: false,
            latencyMs,
            // The message, not the stack: this renders under a red dot in a
            // browser, and the operator's next move is a log dive keyed by the
            // request id anyway.
            error: err instanceof Error ? err.message : 'probe failed',
        };
    }
}

/**
 * Antiphony's own `/health`.
 *
 * Under `VOXPOP_ANTIPHONY_STUB` there is no platform to dial, so the probe
 * reports the stub rather than fabricating a green dot for a service that isn't
 * there. A local operator seeing "stub" learns something true; a green dot
 * would teach them to trust the tile.
 */
async function probeAntiphony(): Promise<AdminUpstreamHealth> {
    if (antiphonyStubEnabled()) {
        return { ok: true, latencyMs: 0, stub: true };
    }

    return probe('antiphony', async (signal) => {
        const res = await fetch(`${antiphonyBaseUrl()}/health`, { signal });
        if (!res.ok) throw new Error(`Antiphony /health returned ${res.status}`);
    });
}

/**
 * A trivial query against Neon.
 *
 * `SELECT 1` rather than a table read: it proves the connection, the
 * credentials and the driver's WebSocket path without depending on any schema
 * existing — so a database that is up but mid-migration reports up, which is
 * the truth an operator needs during exactly that window.
 */
async function probeDatabase(): Promise<AdminUpstreamHealth> {
    return probe('neon', async () => {
        await getSql()`SELECT 1`;
    });
}

/**
 * The pipeline band, or null when the database could not answer.
 *
 * Null rather than zeroes. Zeroed tiles read as "nothing is queued, all is
 * well" — the single most misleading thing this screen could say during an
 * outage — so an unavailable band renders as unavailable and the operator goes
 * looking rather than relaxing.
 */
async function readPipeline(now: Date): Promise<ReplyEnrichmentPipelineCounts | null> {
    try {
        return await withDeadline('pipeline counts', PIPELINE_TIMEOUT_MS, () =>
            replyAppEnrichmentService.countPipeline({
                stuckBefore: new Date(now.getTime() - STUCK_AFTER_MS),
                scoredSince: new Date(now.getTime() - SCORED_WINDOW_MS),
            }),
        );
    } catch (err) {
        logger.warn({ err }, '[admin/overview] pipeline counts unavailable');
        return null;
    }
}

/**
 * Antiphony's tenancy stats, or null when they could not be read in time.
 *
 * Null, not zeroes, for the reason {@link readPipeline} gives. The stats come
 * through a ~60s cache (`tenant-stats.ts`), so most loads never leave the
 * process; a failure is never cached, so the next load tries again.
 */
async function readTenantStats(c: Context | null): Promise<TenantStats | null> {
    try {
        return await withDeadline('tenant stats', STATS_TIMEOUT_MS, () => getTenantStats(c));
    } catch (err) {
        logger.warn({ err }, '[admin/overview] Antiphony tenant stats unavailable');
        return null;
    }
}

/**
 * Open content reports, or null when the count could not be read. Null rather
 * than 0 for the reason {@link readPipeline} gives: "no reports" during an
 * outage is how a report goes unread.
 */
async function readOpenReports(): Promise<number | null> {
    try {
        return await withDeadline('open reports', PIPELINE_TIMEOUT_MS, () => countOpenReports());
    } catch (err) {
        logger.warn({ err }, '[admin/overview] open report count unavailable');
        return null;
    }
}

/**
 * Compose the Overview payload.
 *
 * The five reads run concurrently — they are independent, and this is a screen
 * someone is waiting on. `Promise.all` is safe here *because* every branch
 * already resolved its own failures into values above; none of these can
 * reject.
 *
 * `c` is only for the request id on the Antiphony stats call.
 */
export async function buildAdminOverview(c: Context | null = null): Promise<AdminOverview> {
    const now = new Date();

    const [antiphony, database, counts, stats, openReports] = await Promise.all([
        probeAntiphony(),
        probeDatabase(),
        readPipeline(now),
        readTenantStats(c),
        readOpenReports(),
    ]);

    // `total` belongs to the volume band, not the pipeline tiles; picked apart
    // here so neither band's shape leaks into the other.
    const pipeline = counts
        ? {
              pending: counts.pending,
              stuck: counts.stuck,
              retrying: counts.retrying,
              scoredRecently: counts.scoredRecently,
              scored: counts.scored,
              errors: counts.errors,
              gated: counts.gated,
          }
        : null;

    // The band is Antiphony's numbers first: without them there is nothing to
    // compare against, so a missing stats read nulls the whole band, while a
    // missing app-layer count only nulls its own half.
    const volume = stats
        ? {
              antiphony: stats,
              appLayer: counts ? { replies: counts.total } : null,
              ...(antiphonyStubEnabled() ? { stub: true } : {}),
          }
        : null;

    return {
        generatedAt: now.toISOString(),
        health: { antiphony, database },
        pipeline,
        volume,
        openReports,
        // The window the tiles were computed over, echoed so the UI labels them
        // ("stuck > 1h") from the server's definition rather than repeating the
        // constants in a second place that can drift.
        windows: {
            stuckAfterMinutes: STUCK_AFTER_MS / 60_000,
            scoredWithinHours: SCORED_WINDOW_MS / 3_600_000,
        },
    };
}
