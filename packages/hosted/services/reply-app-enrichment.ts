import type { ReplyAppEnrichmentRecord } from 'shared/types/records';
import type {
    PipelineCountWindow,
    ReplyAppEnrichmentDependencies,
    ReplyAppEnrichmentUpdate,
    ReplyEnrichmentPipelineCounts,
} from '../ports/reply-app-enrichment-dependencies';

/**
 * Storage-agnostic service over `ReplyAppEnrichmentRecord` (Stream 4 F4).
 * Deliberately thin — the same posture as `PersonEnrichmentsService` and
 * `prompt-app-state.ts`'s flat functions: this is a schema/port seam, not a
 * place for business logic. What would normally live here (merging this
 * into a composed reply view, the actual AI producer) is later, separate
 * work — see the port's doc comment for what's not built yet.
 */
export class ReplyAppEnrichmentService {
    constructor(private readonly deps: ReplyAppEnrichmentDependencies) {}

    async get(postId: string): Promise<ReplyAppEnrichmentRecord | null> {
        return this.deps.getEnrichment(postId);
    }

    /** Batched lookup for a thread view — see the port's doc comment. */
    async getForThread(postIds: string[]): Promise<Map<string, ReplyAppEnrichmentRecord>> {
        if (postIds.length === 0) return new Map();
        return this.deps.getEnrichments(postIds);
    }

    async update(postId: string, patch: ReplyAppEnrichmentUpdate): Promise<void> {
        await this.deps.setEnrichment(postId, patch);
    }

    /**
     * The reconciliation sweep's work queue — least-recently-attempted first.
     * See the port for why that ordering is load-bearing.
     */
    async listByAiStatus(
        aiStatus: NonNullable<ReplyAppEnrichmentRecord['aiStatus']>,
        limit: number,
    ): Promise<ReplyAppEnrichmentRecord[]> {
        if (limit <= 0) return [];
        return this.deps.listByAiStatus(aiStatus, limit);
    }

    /**
     * Aggregate counts for the admin console's pipeline band. Pass-through —
     * the cutoffs are the caller's policy, and this service stays a seam.
     */
    async countPipeline(window: PipelineCountWindow): Promise<ReplyEnrichmentPipelineCounts> {
        return this.deps.countPipeline(window);
    }
}
