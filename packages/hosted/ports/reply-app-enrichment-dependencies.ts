import type { ReplyAppEnrichmentRecord } from 'shared/types/records';

/**
 * Partial update to a reply's app-enrichment doc.
 *
 * Three-state, and the distinction is load-bearing:
 *
 *   - **omit** a field → leave whatever is stored untouched (merge-write);
 *   - **set** a field → overwrite it;
 *   - **`null`** → *clear* it, so a later read sees the field as absent.
 *
 * Clearing is what makes read-state and triage reversible: `readAt: null` is
 * "mark unread", and without it marking a reply read is a one-way door (a
 * misclick permanently drains the Unread view). Only the fields the record
 * schema declares nullable can be cleared — today `readAt` and `status` — plus
 * `aiError`, which this type widens on its own: the enrichment pipeline clears
 * the last attempt's failure reason at the start of each new attempt, so a
 * `pending` record's `aiError` always describes the latest one. Widened here
 * rather than in the record schema, because nothing ever stores or reads a null
 * `aiError` — the views built from the record keep their plain `string`.
 *
 * A binding is expected to *remove* the key rather than store a literal null;
 * the Firebase one maps null to `FieldValue.delete()`. Storing null would also
 * read back correctly (the schema admits it), but leaves the doc carrying dead
 * keys forever.
 */
export type ReplyAppEnrichmentUpdate = Partial<Omit<ReplyAppEnrichmentRecord, 'id' | 'aiError'>> & {
    aiError?: string | null;
};

/**
 * Storage port for `ReplyAppEnrichmentRecord` (Stream 4 F4) at
 * `enrichments/replies/items/{postId}` — re-keyed by Antiphony post id, not
 * the legacy `replyId`. The Firebase Admin binding lives in
 * `apps/vox-pop-api/src/adapters/outbound/firebase/` (not yet built — F4
 * landed only this port + the storage-agnostic service); the service
 * ({@link ReplyAppEnrichmentService}) stays storage-agnostic.
 */
export interface ReplyAppEnrichmentDependencies {
    /** Read one enrichment doc by post id. Null if absent. */
    getEnrichment(postId: string): Promise<ReplyAppEnrichmentRecord | null>;

    /**
     * Batched read for a thread view — one round trip regardless of page
     * size (never hydrate in a loop). Missing docs are simply absent from
     * the returned map.
     */
    getEnrichments(postIds: string[]): Promise<Map<string, ReplyAppEnrichmentRecord>>;

    /**
     * Merge-write a partial update (upserts). A `null` value clears that field
     * rather than storing null — see {@link ReplyAppEnrichmentUpdate}.
     */
    setEnrichment(postId: string, update: ReplyAppEnrichmentUpdate): Promise<void>;

    /**
     * The reconciliation sweep's work queue (tech-debt #8, archived to
     * `docs/archive/tech-debt-resolved-2026H1.md`): up to `limit`
     * enrichment docs with the given `aiStatus`, **least-recently-attempted
     * first** (`aiAttemptedAt` ascending, docs never attempted sorting first).
     *
     * The ordering is the contract, not an implementation detail. An
     * unordered/id-ordered version would hand the sweep the same first N docs
     * every pass, so a reply sitting behind a permanently-`pending` one would
     * never be attempted. Callers must write `aiAttemptedAt` on every attempt
     * to keep the rotation honest.
     */
    listByAiStatus(
        aiStatus: NonNullable<ReplyAppEnrichmentRecord['aiStatus']>,
        limit: number,
    ): Promise<ReplyAppEnrichmentRecord[]>;

    /**
     * Aggregate counts for the admin console's pipeline band
     * (`specs/admin-dashboard.md` § 6.1).
     *
     * Counts, not records: the console renders four numbers, and listing the
     * rows to length them would read an unbounded backlog to display a scalar.
     * The binding answers with a single native aggregate query.
     *
     * The **cutoffs are parameters, not policy**. "Stuck" means an hour and
     * "recent" means a day, but those are the console's judgement and belong
     * where the tiles are defined, next to the labels that name them — not
     * buried in a SQL string where changing one would silently not change the
     * other.
     */
    countPipeline(window: PipelineCountWindow): Promise<ReplyEnrichmentPipelineCounts>;
}

/** The two cutoffs {@link ReplyAppEnrichmentDependencies.countPipeline} needs. */
export interface PipelineCountWindow {
    /** A `pending` record last attempted before this is considered stuck. */
    stuckBefore: Date;
    /** A `complete` record attempted at or after this counts as recently scored. */
    scoredSince: Date;
}

/**
 * What the pipeline band renders.
 *
 * `pending` and `stuck` overlap by construction — stuck records are a subset of
 * pending ones. That is deliberate and the console labels them that way: the
 * useful reading is "how much is queued, and how much of it is not moving",
 * which a partition into disjoint buckets would obscure.
 */
export interface ReplyEnrichmentPipelineCounts {
    /** Awaiting enrichment: `aiStatus === 'pending'`. */
    pending: number;
    /** Of those, last attempted before `stuckBefore` — the tile that matters. */
    stuck: number;
    /**
     * Scored since `scoredSince`.
     *
     * Derived from `aiAttemptedAt` on `complete` records rather than a
     * dedicated `scoredAt`, which the record does not carry. Every attempt
     * rewrites `aiAttemptedAt`, so on a record that reached `complete` it *is*
     * the moment it was scored. Exact today; if a future path ever rewrites the
     * field on an already-complete record, this becomes an approximation and
     * the record needs a real `scoredAt`.
     */
    scoredRecently: number;
    /**
     * Every `complete` record, whatever its age. `scoredRecently` is a 24h
     * window, so without this a healthy, settled pipeline reads as five zero
     * tiles beside a non-zero reply count, and the operator cannot tell where
     * the replies went. Also catches `complete` rows with no `aiAttemptedAt`,
     * which the windowed count can never see.
     */
    scored: number;
    /**
     * Of `pending`, those whose latest attempt FAILED (an `aiError` is set) —
     * the model call threw, or the post could not be read. The sweep retries
     * them, so they never age into `stuck`; without this count a scorer that
     * fails every time looks exactly like a queue waiting on transcripts.
     */
    retrying: number;
    /** Terminal-for-now failures: `aiStatus === 'error'`. */
    errors: number;
    /** Skipped because the prompt author is not on `creator_pro`. */
    gated: number;
    /**
     * Every enrichment record, whatever its status: the app layer's count of
     * replies. Effectively exact — every reply gets a record at the create seam
     * and loses it on deletion — so the Overview's volume band sets it beside
     * Antiphony's reply count as a drift check (`specs/admin-dashboard.md`
     * § 6.5). Counted in the same scan as the tiles above, so it costs nothing.
     */
    total: number;
}

