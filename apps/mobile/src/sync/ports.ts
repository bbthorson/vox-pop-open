import type { InboxRow, OutboxOp, OutboxRow, ScreeningRow } from '@/db';

/**
 * The sync engine's dependency surface.
 *
 * **Why ports and not direct imports.** `flush.ts` and `pull.ts` hold the part
 * of sync most likely to silently lose a user's write — which write goes to
 * which endpoint, which failure burns a retry, which side wins a conflict — and
 * `vitest.config.ts` can only reach modules that import neither `op-sqlite` nor
 * `react-native`. `@/db` and `@/lib/api-client` are both, so importing either
 * from those files would put the whole thing out of the suite's reach.
 *
 * Naming the four things sync needs (a clock, HTTP, the outbox, the two mirrors
 * it reconciles) as interfaces keeps flush/pull pure: `engine.ts` binds them to
 * the real modules, and a test binds them to fakes. The row types come in as
 * `import type`, which is erased at compile time — the same trick
 * `reply-wire.ts` and `inbox-cache.ts` use.
 */

/** Categories the outbox routes. Raw contacts are device-canonical and never queued. */
export type OutboxEntity = 'crm_enrichment' | 'screening';
/**
 * Re-exported from `@/db`, which owns it alongside the row it sits on.
 *
 * Of its three values, `merge` is `crm_enrichment`-only and fires once per
 * contact: it read-modify-writes the person's notes instead of overwriting
 * them, because it carries a note authored while the contact had no account and
 * the server may hold one written elsewhere. See `mergeNotes` in `crm-wire.ts`.
 */
export type { OutboxOp };

/**
 * HTTP against the BFF, already unwrapped from the `{ success, data }`
 * envelope — so every method resolves to the `data` payload, still `unknown`
 * because validating it is the caller's job at its own boundary.
 *
 * Rejections are expected to carry a numeric `status` for anything the server
 * answered (see `ApiError`); anything without one reads as "never reached the
 * server" and is retried rather than counted against the row. See `failure.ts`.
 */
export interface SyncTransport {
    get(path: string): Promise<unknown>;
    post(path: string, body?: unknown): Promise<unknown>;
    patch(path: string, body?: unknown): Promise<unknown>;
    delete(path: string): Promise<unknown>;
}

/** The write-behind queue, as the engine uses it. Implemented by `outbox.ts`. */
export interface OutboxStore {
    /** Oldest-first rows still worth attempting (excludes the retired ones). */
    pending(limit?: number): OutboxRow[];
    /** Drop a row that reached its backend. */
    remove(id: number): void;
    /** Count one rejection against a row and record why. */
    markFailed(id: number, error: string): void;
    /**
     * Every `entity_id` this category still has an unflushed write for —
     * INCLUDING rows retired past `MAX_ATTEMPTS`.
     *
     * This is the pull's dirty-set: a local write the server has not confirmed
     * must survive a pull, and a write that is stuck is still a write the user
     * made. Retired rows keep protecting their row until the user retries or
     * discards them from the stuck-writes screen, which is the only thing that
     * makes "your edit is stuck" honest — the alternative silently replaces it
     * with the server's value on the next refresh.
     */
    unflushedEntityIds(entity: OutboxEntity): Set<string>;
}

/** `screening_cache` reads/writes the engine performs. Implemented by `services/screening.ts`. */
export interface ScreeningStore {
    listCached(): ScreeningRow[];
    /** Apply one reconciled pull in a single transaction. */
    applyPulled(upserts: readonly ScreeningRow[], deleteIds: readonly string[]): void;
    /**
     * Re-key a rule created offline onto the id the server minted for it, in
     * the cache AND in any outbox rows still pointing at the local id.
     */
    rekeyRule(localId: string, serverId: string): void;
}

/** `inbox_cache` writes the engine performs. Implemented by `services/inbox.ts`. */
export interface InboxStore {
    upsertCached(rows: InboxRow[]): void;
}

/** Everything `flushOutbox` and `pullDeltas` are allowed to touch. */
export interface SyncDeps {
    /** Injected so tests can pin timestamps; `engine.ts` binds `Date.now`. */
    now(): number;
    transport: SyncTransport;
    outbox: OutboxStore;
    screening: ScreeningStore;
    inbox: InboxStore;
}
