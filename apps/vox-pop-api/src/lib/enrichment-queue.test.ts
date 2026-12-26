import { describe, it, expect, vi, beforeEach } from 'vitest';

const calls: string[] = [];

vi.mock('./ports/bindings.js', () => ({
    replyAppEnrichmentService: { update: vi.fn(async () => void calls.push('row')) },
}));
vi.mock('./reply-enrichment.js', () => ({ runReplyEnrichment: vi.fn(async () => ({ status: 'pending' })) }));

const { enqueueReplyEnrichment } = await import('./enrichment-queue.js');
const { ENRICHMENT_PENDING_KEY, bindEnrichmentPendingFlag } = await import('./enrichment-pending-flag.js');

const put = vi.fn(async (key: string) => void calls.push(key));

beforeEach(() => {
    calls.length = 0;
    bindEnrichmentPendingFlag({ OAUTH_KV: { put, get: vi.fn(), delete: vi.fn() } });
});

describe('enqueueReplyEnrichment', () => {
    const input = { postId: 'r1', parentUri: 'at://did:plc:a/b/c', authorId: 'u1' };

    it('marks work pending for the cron, after the row is written', async () => {
        await enqueueReplyEnrichment(input);

        expect(calls).toEqual(['row', ENRICHMENT_PENDING_KEY]);
    });

    it('still resolves when the marker cannot be written', async () => {
        put.mockRejectedValueOnce(new Error('kv down'));

        await expect(enqueueReplyEnrichment(input)).resolves.toBeUndefined();
    });
});
