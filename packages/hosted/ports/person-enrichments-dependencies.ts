import type { PersonEnrichmentRecord } from 'shared/types/records';

/** Partial notes/tags update — omit a field to leave it untouched. */
export interface PersonEnrichmentUpdate {
    notes?: string;
    tags?: string[];
}

/**
 * Storage port for per-viewer people enrichment (CRM notes/tags + identity
 * merge) at `enrichments/people/items/{viewerUid}_{targetUid}`. The Firebase
 * Admin binding lives in `apps/relationships/src/adapters/outbound/firebase/`;
 * the service ({@link PersonEnrichmentsService}) stays storage-agnostic.
 */
export interface PersonEnrichmentsDependencies {
    /** Read one enrichment doc by (viewer, target). Null if absent. */
    getEnrichment(viewerUid: string, targetUid: string): Promise<PersonEnrichmentRecord | null>;

    /** Merge-write notes/tags (partial); stamps `lastUpdated`. Upserts. */
    setEnrichment(viewerUid: string, targetUid: string, update: PersonEnrichmentUpdate): Promise<void>;

    /**
     * Append a scheme-prefixed identifier (e.g. `uid:…`, `did:…`, `tel:…`)
     * to the primary person's `aliases` set (dedup, upsert); stamps
     * `lastUpdated`.
     */
    appendAlias(viewerUid: string, primaryUid: string, alias: string): Promise<void>;

    /** Every enrichment doc owned by this viewer (used to build the merge-map). */
    listViewerEnrichments(viewerUid: string): Promise<PersonEnrichmentRecord[]>;
}
