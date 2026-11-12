import type { Context } from 'hono';
import { XRPC_NSID } from 'shared/nsid';
import { TenantStatsSchema, type TenantStats } from 'shared/types/stats';
import { callAntiphonyXrpc, type XrpcResult } from './antiphony-xrpc.js';

/**
 * Antiphony's tenancy-wide counts (`dev.antiphony.tenant.getStats`), cached.
 *
 * The admin Overview's volume band reads these (`specs/admin-dashboard.md`
 * § 6.6). Upstream rate-limits the method to **60 a minute per client IP**,
 * and a Worker's egress IP is shared with everything else this service sends,
 * so the BFF must not call it on every Overview load. A copy younger than
 * {@link TENANT_STATS_TTL_MS} is served instead; the response's own `asOf`
 * says how old the numbers are, so the screen can show it.
 *
 * ## An in-memory cache, on purpose
 *
 * The cache lives in module scope, so it lasts as long as the Worker isolate:
 * seconds to minutes, and one copy per isolate. That is fine here. The aim is
 * to keep a handful of operators refreshing one screen well under the limit,
 * not to give every isolate the same numbers, and a cold isolate costs one
 * call. A KV or Postgres cache would add a write path and a staleness question
 * for a figure that is advisory and already labelled with its age.
 *
 * ## Failures are never cached
 *
 * Only a validated success is stored. A failed fetch throws
 * {@link TenantStatsUnavailableError} and stores nothing, so the next load
 * retries rather than serving a failure for a minute. Nor is an expired copy
 * served in its place: numbers older than the TTL are not passed off as
 * current. Callers turn the throw into a null band; see `admin-overview.ts`.
 */

/** How long one copy is served for. About the upstream limit's own window. */
export const TENANT_STATS_TTL_MS = 60_000;

/** Why the stats could not be read: the failed XRPC result, for the log. */
export class TenantStatsUnavailableError extends Error {
    constructor(readonly result: Exclude<XrpcResult<TenantStats>, { ok: true }>) {
        super(
            result.kind === 'xrpc'
                ? `getStats failed: ${result.error} (${result.status})`
                : result.kind === 'transport' && result.timedOut
                  ? 'getStats timed out'
                  : `getStats failed: ${result.message}`,
        );
        this.name = 'TenantStatsUnavailableError';
    }
}

let cached: { stats: TenantStats; fetchedAt: number } | null = null;

/**
 * The call in flight, if any. Concurrent loads on a cold or expired cache share
 * it rather than each spending one of the 60, and a load that gave up waiting
 * (the Overview's deadline) still lets it land in the cache for the next one.
 */
let inflight: Promise<TenantStats> | null = null;

/** Test seam: forget the cached copy and any call in flight. */
export function resetTenantStatsCacheForTests(): void {
    cached = null;
    inflight = null;
}

async function fetchTenantStats(c: Context | null): Promise<TenantStats> {
    const result = await callAntiphonyXrpc(c, { type: 'query', nsid: XRPC_NSID.GetStats }, TenantStatsSchema);
    if (!result.ok) throw new TenantStatsUnavailableError(result);
    cached = { stats: result.data, fetchedAt: Date.now() };
    return result.data;
}

/**
 * The tenant's stats, from the cache when a copy is younger than the TTL, else
 * from Antiphony. Throws {@link TenantStatsUnavailableError} when it has to
 * fetch and the fetch fails.
 */
export async function getTenantStats(c: Context | null): Promise<TenantStats> {
    if (cached && Date.now() - cached.fetchedAt < TENANT_STATS_TTL_MS) return cached.stats;

    inflight ??= fetchTenantStats(c).finally(() => {
        inflight = null;
    });
    return inflight;
}
