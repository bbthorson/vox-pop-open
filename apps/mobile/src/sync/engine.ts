import { apiClient } from '@/lib/api-client';
import * as inbox from '@/services/inbox';
import * as screening from '@/services/screening';
import { coalesce } from './coalesce';
import { flushOutbox as runFlush, type FlushResult } from './flush';
import * as outbox from './outbox';
import type { SyncDeps } from './ports';
import { pullDeltas } from './pull';

/**
 * Sync engine (spec § 3) — the wiring, and the only impure file in `src/sync`.
 *
 * On connectivity the engine does two things, in order:
 *   1. FLUSH the outbox (push local offline edits to their canonical backend).
 *   2. PULL deltas (reconcile the device mirrors against the backend).
 *
 * Flush first, always: pulling before pushing would reconcile against a server
 * that has not yet been told what the device did, and the pull would then have
 * to protect every queued row from its own answer. Pushing first means most
 * passes pull into a cache that already agrees.
 *
 * The bodies live in `flush.ts` and `pull.ts` and the concurrency rule in
 * `coalesce.ts`, all of which are pure and therefore covered by the vitest
 * suite; this module is only the binding to the real transport and stores
 * (`ports.ts` explains the split). `scheduler.ts` owns *when* a pass runs.
 *
 * Conflict resolution is per-field LAST-WRITE-WINS on `updated_at`, behind a
 * guard for writes the server has not confirmed — see `screening-merge.ts` for
 * the screening case and `services/inbox-cache.ts` for the inbox's stronger
 * variant. Spec § 13 tracks revisiting LWW if multi-device contention appears.
 */

export interface SyncResult {
    flushed: number;
    failed: number;
    pulled: number;
    /**
     * A backend was unreachable, so this pass is not evidence that the device is
     * in sync. `scheduler.ts` turns this into a backoff retry — it is the app's
     * only signal that connectivity came back, since there is no network
     * listener in the dependency tree (see `backoff.ts`).
     */
    stalled: boolean;
}

/** The real bindings. Tests build their own and call `flushOutbox`/`pullDeltas` directly. */
const deps: SyncDeps = {
    now: () => Date.now(),
    transport: {
        // The envelope-aware variants: every method resolves to `data`, so the
        // pure half never has to know the envelope exists.
        get: (path) => apiClient.getData<unknown>(path),
        post: (path, body) => apiClient.postData<unknown>(path, body),
        patch: (path, body) => apiClient.patchData<unknown>(path, body),
        delete: (path) => apiClient.deleteData<unknown>(path),
    },
    outbox: {
        pending: outbox.pending,
        remove: outbox.remove,
        markFailed: outbox.markFailed,
        unflushedEntityIds: outbox.unflushedEntityIds,
    },
    screening: {
        listCached: screening.listCachedRules,
        applyPulled: screening.applyPulledRules,
        rekeyRule: screening.rekeyRule,
    },
    inbox: {
        upsertCached: inbox.upsertCached,
    },
};

/**
 * Full sync pass: flush the outbox, then pull deltas.
 *
 * Safe to call repeatedly and safe to call concurrently — `coalesce` holds that
 * rule (and explains it): at most one pass runs at a time, and a caller who
 * arrives mid-pass is owed a pass that starts after they called, which is what
 * makes the post-write trigger honest.
 *
 * Never rejects. A pass that could not reach the network is a result
 * (`stalled: true`), not an error, so the fire-and-forget triggers in
 * `scheduler.ts` need no `.catch`.
 */
export const sync: () => Promise<SyncResult> = coalesce(runPass);

/**
 * Flush only — no pull.
 *
 * The narrower entry point the Relationships tab already uses: `services/people.ts`
 * kicks one after every CRM write, and it wants the queue drained, not the inbox
 * refreshed. Kept as its own export rather than redirected at {@link sync} so a
 * notes autosave does not pull a feed page per keystroke burst.
 *
 * Coalesced on the same rule as `sync()` (see `coalesce.ts`): at most one flush
 * at a time, and a caller arriving mid-flush is owed one that starts after they
 * called — which is what makes kicking it from inside `enqueue` correct.
 */
export const flushOutbox: () => Promise<FlushResult> = coalesce(async () => {
    try {
        return await runFlush(deps);
    } catch (err) {
        // Same reasoning as `runPass` below: the callers are fire-and-forget, so
        // a local-DB failure must not surface as an unhandled rejection.
        console.warn('[sync] flush failed', err);
        return { flushed: 0, failed: 0, stalled: true };
    }
});

async function runPass(): Promise<SyncResult> {
    try {
        return await attemptPass();
    } catch (err) {
        // `flushOutbox` handles every per-row failure itself, so reaching here
        // means the local DB refused a read or a write — a real bug, not a
        // network condition. It is still reported as `stalled` rather than
        // rethrown: `sync()` is called fire-and-forget from three places, and
        // an unhandled rejection on a background timer would take the app down
        // over a queue the user cannot see. Backoff caps the retry at 5 min.
        console.warn('[sync] pass failed', err);
        return { flushed: 0, failed: 0, pulled: 0, stalled: true };
    }
}

async function attemptPass(): Promise<SyncResult> {
    // Through the exported, COALESCED `flushOutbox` rather than `runFlush`
    // directly. `services/people.ts` kicks a flush after every CRM write, so a
    // write landing while a pass is in flight would otherwise put two
    // independent flushes over the same `pending()` rows — each POSTing them,
    // and racing `remove()` against `markFailed()` for the same row. One
    // coalescer for the flush, one for the pass, and the two nest safely.
    const flush = await flushOutbox();

    // A stalled flush means the backend is unreachable; the pull would only
    // discover the same thing more slowly, and it would do so with a queue we
    // know is not yet pushed — the exact ordering the flush-first rule exists
    // to avoid.
    if (flush.stalled) {
        return { flushed: flush.flushed, failed: flush.failed, pulled: 0, stalled: true };
    }

    const pull = await pullDeltas(deps);
    return {
        flushed: flush.flushed,
        failed: flush.failed,
        pulled: pull.pulled,
        stalled: pull.stalled,
    };
}
