/**
 * "Is there anything for the enrichment sweep to do?", answered without the
 * database.
 *
 * The sweep's cron fires often, and asking Postgres for pending replies wakes a
 * serverless database that had autosuspended, even when the answer is none. So
 * the producer leaves a marker in KV and the scheduled sweep reads that first.
 *
 * The marker is a hint, never the queue: `aiStatus: 'pending'` in Postgres stays
 * the source of truth. The hourly cron, which wakes the database anyway, runs
 * the sweep whatever the marker says (`worker.ts`), so a lost write or a reply
 * marked pending outside the Worker (`scripts/`) waits at most an hour.
 *
 * Every failure answers "there may be work", which is the behaviour before the
 * marker existed. So does a deployment with no KV binding.
 *
 * Shares the `OAUTH_KV` namespace so no new resource has to be provisioned. The
 * `cron:` prefix is clear of the OAuth provider's `client:`, `grant:` and
 * `token:` keys.
 */
import { logger } from './logger.js';

export const ENRICHMENT_PENDING_KEY = 'cron:enrichment-pending';

/** The KV methods used here, typed structurally like `lib/workers-ai.ts`. */
interface FlagStore {
    get(key: string): Promise<string | null>;
    put(key: string, value: string): Promise<void>;
    delete(key: string): Promise<void>;
}

let store: FlagStore | undefined;

/** Called by `worker.ts` with each handler's `env`. Idempotent. */
export function bindEnrichmentPendingFlag(env: unknown): void {
    const kv = typeof env === 'object' && env !== null && 'OAUTH_KV' in env ? env.OAUTH_KV : undefined;
    if (isFlagStore(kv)) store = kv;
}

function isFlagStore(x: unknown): x is FlagStore {
    return (
        typeof x === 'object' &&
        x !== null &&
        'get' in x &&
        typeof x.get === 'function' &&
        'put' in x &&
        typeof x.put === 'function' &&
        'delete' in x &&
        typeof x.delete === 'function'
    );
}

/** Never rejects: a failed write is covered by the hourly pass. */
export async function markEnrichmentPending(): Promise<void> {
    try {
        await store?.put(ENRICHMENT_PENDING_KEY, '1');
    } catch (err) {
        logger.warn({ err }, '[enrichment-flag] could not set the pending marker');
    }
}

/** Never rejects: a marker left behind only costs one extra sweep. */
export async function clearEnrichmentPending(): Promise<void> {
    try {
        await store?.delete(ENRICHMENT_PENDING_KEY);
    } catch (err) {
        logger.warn({ err }, '[enrichment-flag] could not clear the pending marker');
    }
}

export async function mayHaveEnrichmentPending(): Promise<boolean> {
    if (!store) return true;
    try {
        return (await store.get(ENRICHMENT_PENDING_KEY)) !== null;
    } catch (err) {
        logger.warn({ err }, '[enrichment-flag] could not read the pending marker');
        return true;
    }
}

/** Test seam: forget the bound store. */
export function resetEnrichmentPendingFlagForTest(): void {
    store = undefined;
}
