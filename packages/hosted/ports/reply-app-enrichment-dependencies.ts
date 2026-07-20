import type { ReplyAppEnrichmentRecord } from 'shared/types/records';

/** Partial update to a reply's app-enrichment doc — omit a field to leave it untouched. */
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

    /** Merge-write a partial update (upserts). */
    setEnrichment(postId: string, update: ReplyAppEnrichmentUpdate): Promise<void>;

    /**
     * The reconciliation sweep's work queue (tech-debt #8): up to `limit`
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
