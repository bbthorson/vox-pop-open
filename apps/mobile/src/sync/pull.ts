import { ReplyFeedSchema, toInboxRows } from '@/services/reply-wire';
import { buildFeedPath, type InboxFilters } from '@/services/inbox-query';
import { classifyFailure } from './failure';
import type { SyncDeps } from './ports';
import { planScreeningMerge } from './screening-merge';
import { ScreeningRuleListSchema, toScreeningRow } from './screening-wire';

/**
 * The delta pull — reconciling the device mirrors against their backends.
 *
 * **This module is pure**: everything it touches arrives through `SyncDeps`
 * (`ports.ts` explains why). `engine.ts` binds the real transport and stores.
 *
 * Two of the three mirrors in spec § 3 are pulled here:
 *
 *   - `screening_cache` ← BFF `GET /api/v1/users/me/screening`, reconciled by
 *     `planScreeningMerge` (per-field LWW on `updated_at`, behind an
 *     unflushed-write guard).
 *   - `inbox_cache`     ← BFF `GET /api/v1/replies/feed`, reconciled by
 *     `services/inbox.ts`'s `upsertCached`.
 *
 * The third, `crm_enrichment_mirror`, is **not pulled**, because the endpoint
 * that would make it a pull does not exist: spec § 7 item 2 lists the bulk
 * list/delta route as unbuilt and the BFF has only per-target `GET
 * /people/{targetUid}/notes`. Pulling the mirror through that would be one
 * request per mirrored contact — the N+1 the bulk endpoint exists to prevent,
 * and one the app would pay on every foreground. So CRM stays write-through
 * (flushed, never pulled) until § 7 item 2 lands, and a notes edit made on the
 * web dashboard does not reach the handset. See `crm-wire.ts`.
 *
 * ## Why the two pulls do not share a failure
 *
 * Each source is attempted independently and its error caught locally. They are
 * unrelated backends' worth of unrelated data, and a screening endpoint having
 * a bad minute is no reason for the inbox to go unrefreshed. A transient
 * failure on either sets `stalled`, which is what makes the scheduler back off.
 */

export interface PullResult {
    /** Rows written to a mirror — upserts plus deletions. */
    pulled: number;
    /** True when a source was unreachable. */
    stalled: boolean;
}

/**
 * The filter the background pull refreshes under.
 *
 * `all` rather than the inbox's default `live`, because this pull serves the
 * cache rather than a screen: it is the superset, so one request refreshes what
 * every view renders from. The feed is merge-only (see the long note in
 * `services/inbox.ts`), so a page never evicts anything the narrower views had.
 */
const PULL_FILTERS: InboxFilters = { view: 'all', promptId: null };

export async function pullDeltas(deps: SyncDeps): Promise<PullResult> {
    let pulled = 0;
    let stalled = false;

    for (const source of [pullScreening, pullInbox]) {
        try {
            pulled += await source(deps);
        } catch (err) {
            if (classifyFailure(err) === 'transient') stalled = true;
            // A permanent failure here is a contract mismatch, not a lost write:
            // a pull authors nothing, so there is nothing to retire or surface.
            // The mirror simply keeps the values it had.
        }
    }

    return { pulled, stalled };
}

/**
 * `screening_cache` ← `GET /api/v1/users/me/screening`.
 *
 * `requestedAt` is read BEFORE the request and used as every incoming row's
 * `updated_at`. That is the whole conflict policy in one line: the server's
 * answer is stamped with the latest moment it is known to have been true, so a
 * local edit made while the request was in flight carries a later stamp and
 * survives. See `screening-merge.ts`.
 */
async function pullScreening(deps: SyncDeps): Promise<number> {
    const requestedAt = deps.now();
    const wire = ScreeningRuleListSchema.parse(
        await deps.transport.get('/users/me/screening'),
    );

    const plan = planScreeningMerge({
        cached: deps.screening.listCached(),
        incoming: wire.map((rule) => toScreeningRow(rule, requestedAt)),
        protectedIds: deps.outbox.unflushedEntityIds('screening'),
        requestedAt,
    });

    deps.screening.applyPulled(plan.upserts, plan.deleteIds);
    return plan.upserts.length + plan.deleteIds.length;
}

/**
 * `inbox_cache` ← the newest page of `GET /api/v1/replies/feed`.
 *
 * Reconciliation is `upsertCached`'s, not this module's, and deliberately so:
 * `inbox_cache` already carries a **stronger** per-field policy than timestamp
 * LWW. Its three device-authored columns (`is_unread`, `status`, `notes`) are
 * protected by `local_dirty` until the server's value AGREES with the local
 * one, which converges without needing to know when either write happened —
 * see the convergence rule in `services/inbox-cache.ts`. Layering LWW on top of
 * that would be a second conflict policy fighting the first, and the field the
 * brief singles out (`is_unread`, cleared locally the instant a voicemail is
 * opened) is exactly the one it would get wrong: the pull's stamp is always
 * newer than the tap that preceded it, so LWW alone would put the unread dot
 * straight back.
 *
 * Every other column is server-authored, so there is no conflict to resolve —
 * LWW there degenerates to "the pull wins", which is what the upsert does.
 *
 * Rows are stamped with the request time for the same reason the screening pull
 * is, so the two mirrors describe "as of" the same kind of instant.
 */
async function pullInbox(deps: SyncDeps): Promise<number> {
    const requestedAt = deps.now();
    const feed = ReplyFeedSchema.parse(
        await deps.transport.get(buildFeedPath(PULL_FILTERS, null)),
    );

    const rows = toInboxRows(feed.items, requestedAt);
    deps.inbox.upsertCached(rows);
    return rows.length;
}
