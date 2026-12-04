import { describe, it, expect } from 'vitest';
import { ReplyAppEnrichmentService } from './reply-app-enrichment';
import type {
    ReplyAppEnrichmentDependencies,
    ReplyEnrichmentPipelineCounts,
} from '../ports/reply-app-enrichment-dependencies';
import type { ReplyAppEnrichmentRecord } from 'shared/types/records';

/**
 * Unit tests for ReplyAppEnrichmentService (Stream 4 F4). Deliberately
 * thin — the service has no business logic beyond delegating to the port —
 * so these mostly confirm the delegation + the empty-input short-circuit on
 * `getForThread` (mirrors `getPromptAppStates`'s empty-array guard).
 */

const ZERO_COUNTS: ReplyEnrichmentPipelineCounts = {
    pending: 0,
    stuck: 0,
    scoredRecently: 0,
    scored: 0,
    retrying: 0,
    errors: 0,
    gated: 0,
    total: 0,
};

function fakeDeps(initial: ReplyAppEnrichmentRecord[] = []) {
    const store = new Map<string, ReplyAppEnrichmentRecord>(initial.map((r) => [r.id, r]));
    const setCalls: { postId: string; update: unknown }[] = [];
    const deps: ReplyAppEnrichmentDependencies = {
        async getEnrichment(postId) {
            return store.get(postId) ?? null;
        },
        async getEnrichments(postIds) {
            const result = new Map<string, ReplyAppEnrichmentRecord>();
            for (const id of postIds) {
                const rec = store.get(id);
                if (rec) result.set(id, rec);
            }
            return result;
        },
        async setEnrichment(postId, update) {
            setCalls.push({ postId, update });
            // `aiError: null` is the port's "clear it"; the record type has no null.
            const { aiError, ...rest } = update;
            const next: ReplyAppEnrichmentRecord = { ...(store.get(postId) ?? { id: postId }), ...rest };
            if (aiError === null) delete next.aiError;
            else if (aiError !== undefined) next.aiError = aiError;
            store.set(postId, next);
        },
        async listByAiStatus(aiStatus, limit) {
            return [...store.values()].filter((r) => r.aiStatus === aiStatus).slice(0, limit);
        },
        async countPipeline() {
            return ZERO_COUNTS;
        },
    };
    return { deps, store, setCalls };
}

describe('ReplyAppEnrichmentService', () => {
    it('get() returns null when no enrichment doc exists', async () => {
        const { deps } = fakeDeps();
        const svc = new ReplyAppEnrichmentService(deps);

        expect(await svc.get('p1')).toBeNull();
    });

    it('get() returns the stored record', async () => {
        const { deps } = fakeDeps([{ id: 'p1', transcription: 'hello', aiStatus: 'complete' }]);
        const svc = new ReplyAppEnrichmentService(deps);

        expect(await svc.get('p1')).toEqual({ id: 'p1', transcription: 'hello', aiStatus: 'complete' });
    });

    it('getForThread() short-circuits on an empty input without calling the port', async () => {
        let called = false;
        const deps: ReplyAppEnrichmentDependencies = {
            async getEnrichment() { return null; },
            async getEnrichments() { called = true; return new Map(); },
            async setEnrichment() {},
            async listByAiStatus() { return []; },
            async countPipeline() { return ZERO_COUNTS; },
        };
        const svc = new ReplyAppEnrichmentService(deps);

        const result = await svc.getForThread([]);

        expect(result.size).toBe(0);
        expect(called).toBe(false);
    });

    it('getForThread() batches a lookup, omitting ids with no doc', async () => {
        const { deps } = fakeDeps([
            { id: 'p1', aiStatus: 'complete', sentiment: 'Positive' },
            { id: 'p2', aiStatus: 'pending' },
        ]);
        const svc = new ReplyAppEnrichmentService(deps);

        const result = await svc.getForThread(['p1', 'p2', 'p3-missing']);

        expect(result.get('p1')).toEqual({ id: 'p1', aiStatus: 'complete', sentiment: 'Positive' });
        expect(result.get('p2')).toEqual({ id: 'p2', aiStatus: 'pending' });
        expect(result.has('p3-missing')).toBe(false);
    });

    it('update() delegates a partial patch to the port as a merge-write', async () => {
        const { deps, setCalls } = fakeDeps();
        const svc = new ReplyAppEnrichmentService(deps);

        await svc.update('p1', { aiStatus: 'complete', transcription: 'hi' });

        expect(setCalls).toEqual([{ postId: 'p1', update: { aiStatus: 'complete', transcription: 'hi' } }]);
    });
});
