import { describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/api-client', () => ({
    apiClient: {
        getData: vi.fn(),
        postData: vi.fn(),
        patchData: vi.fn(),
        deleteData: vi.fn(),
    },
}));

vi.mock('@/services/inbox', () => ({ upsertCached: vi.fn() }));
vi.mock('@/services/screening', () => ({
    listCachedRules: vi.fn(),
    applyPulledRules: vi.fn(),
    rekeyRule: vi.fn(),
}));
vi.mock('./outbox', () => ({
    pending: vi.fn(),
    remove: vi.fn(),
    markFailed: vi.fn(),
    unflushedEntityIds: vi.fn(),
}));

const runFlushMock = vi.fn();
vi.mock('./flush', () => ({
    flushOutbox: runFlushMock,
}));

const pullDeltasMock = vi.fn();
vi.mock('./pull', () => ({
    pullDeltas: pullDeltasMock,
}));

const { sync, flushOutbox } = await import('./engine');

describe('sync engine', () => {
    it('flushes first and then pulls deltas when flush succeeds', async () => {
        const order: string[] = [];
        runFlushMock.mockImplementation(async () => {
            order.push('flush');
            return { flushed: 2, failed: 0, stalled: false };
        });
        pullDeltasMock.mockImplementation(async () => {
            order.push('pull');
            return { pulled: 5, stalled: false };
        });

        await expect(sync()).resolves.toEqual({ flushed: 2, failed: 0, pulled: 5, stalled: false });
        expect(order).toEqual(['flush', 'pull']);
    });

    it('skips pullDeltas when flush stalls', async () => {
        runFlushMock.mockResolvedValue({ flushed: 1, failed: 0, stalled: true });

        await expect(sync()).resolves.toEqual({ flushed: 1, failed: 0, pulled: 0, stalled: true });
        expect(pullDeltasMock).not.toHaveBeenCalled();
    });

    it('turns unexpected local-DB exceptions into stalled results without rejecting', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});

        runFlushMock.mockRejectedValue(new Error('sqlite locked'));
        await expect(flushOutbox()).resolves.toEqual({ flushed: 0, failed: 0, stalled: true });

        runFlushMock.mockResolvedValue({ flushed: 0, failed: 0, stalled: false });
        pullDeltasMock.mockRejectedValue(new Error('sqlite corrupt'));
        await expect(sync()).resolves.toEqual({ flushed: 0, failed: 0, pulled: 0, stalled: true });
    });
});
