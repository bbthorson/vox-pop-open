import type { AdminOverview, AdminUpstreamHealth } from 'shared/api-codecs';
import { antiphonyBaseUrl } from './antiphony-client.js';
import { antiphonyStubEnabled } from './antiphony-stub.js';
import { getSql } from './neon.js';
import { logger } from './logger.js';
import { replyAppEnrichmentService } from './ports/bindings.js';

/**
 * The admin console's Overview screen, composed
 * (`specs/admin-dashboard.md` § 6.1).
 *
 * Two bands in P0: **upstream health** (is anything on fire?) and **the
 * enrichment pipeline** (is the one thing that rots silently still moving?).
 * The volume band — users/prompts/replies over 24h and 7d — is P3 and
 * deliberately absent; § 6.5 explains why those numbers would be approximate,
 * and an unlabelled approximate number on a health screen is worse than no
 * number.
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
 * Antiphony and Neon. There is no store *choice* to report any more: the
 * Firebase adapters were deleted with the Cloudflare move, so `getSql()` is the
 * one database this service talks to and the health dot can name it outright
 * rather than asking which of two is live.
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
async function readPipeline(now: Date): Promise<AdminOverview['pipeline']> {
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
 * Compose the Overview payload.
 *
 * The three reads run concurrently — they are independent, and this is a screen
 * someone is waiting on. `Promise.all` is safe here *because* every branch
 * already resolved its own failures into values above; none of these can
 * reject.
 */
export async function buildAdminOverview(): Promise<AdminOverview> {
    const now = new Date();

    const [antiphony, database, pipeline] = await Promise.all([
        probeAntiphony(),
        probeDatabase(),
        readPipeline(now),
    ]);

    return {
        generatedAt: now.toISOString(),
        health: { antiphony, database },
        pipeline,
        // The window the tiles were computed over, echoed so the UI labels them
        // ("stuck > 1h") from the server's definition rather than repeating the
        // constants in a second place that can drift.
        windows: {
            stuckAfterMinutes: STUCK_AFTER_MS / 60_000,
            scoredWithinHours: SCORED_WINDOW_MS / 3_600_000,
        },
    };
}
