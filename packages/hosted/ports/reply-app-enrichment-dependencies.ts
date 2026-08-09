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
 * schema declares nullable can be cleared — today `readAt` and `status`.
 *
 * A binding is expected to *remove* the key rather than store a literal null;
 * the Firebase one maps null to `FieldValue.delete()`. Storing null would also
 * read back correctly (the schema admits it), but leaves the doc carrying dead
 * keys forever.
 */
export type ReplyAppEnrichmentUpdate = Partial<Omit<ReplyAppEnrichmentRecord, 'id'>>;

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
}
