import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { AppStateStatus } from 'react-native';
import { BACKOFF_BASE_MS } from './backoff';

let appStateHandler: ((status: AppStateStatus) => void) | null = null;
const removeAppState = vi.fn();
vi.mock('react-native', () => ({
    AppState: {
        addEventListener: vi.fn((_event: string, cb: (status: AppStateStatus) => void) => {
            appStateHandler = cb;
            return { remove: removeAppState };
        }),
    },
}));

const syncMock = vi.fn();
vi.mock('./engine', () => ({
    sync: syncMock,
}));

let enqueueListener: (() => void) | null = null;
const unsubOutbox = vi.fn();
vi.mock('./outbox', () => ({
    onEnqueue: vi.fn((cb: () => void) => {
        enqueueListener = cb;
        return unsubOutbox;
    }),
}));

const { requestSync, startSyncTriggers } = await import('./scheduler');

async function flushMicrotasks(): Promise<void> {
    await Promise.resolve();
    await Promise.resolve();
}

describe('sync scheduler', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        appStateHandler = null;
        enqueueListener = null;
        syncMock.mockResolvedValue({ flushed: 0, failed: 0, pulled: 0, stalled: false });
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('runs a cold-launch pass, ignores double-install, and tears down cleanly', async () => {
        const stop = startSyncTriggers();
        const noopStop = startSyncTriggers();
        await flushMicrotasks();

        expect(syncMock).toHaveBeenCalledTimes(1);

        // Enqueue trigger fires a sync pass.
        enqueueListener?.();
        await flushMicrotasks();
        expect(syncMock).toHaveBeenCalledTimes(2);

        // Background AppState is ignored; active triggers a pass.
        appStateHandler?.('background');
        await flushMicrotasks();
        expect(syncMock).toHaveBeenCalledTimes(2);

        appStateHandler?.('active');
        await flushMicrotasks();
        expect(syncMock).toHaveBeenCalledTimes(3);

        // Double-install returned a no-op; real teardown unsubscribes both.
        noopStop();
        expect(unsubOutbox).not.toHaveBeenCalled();

        stop();
        expect(unsubOutbox).toHaveBeenCalledTimes(1);
        expect(removeAppState).toHaveBeenCalledTimes(1);
    });

    it('schedules exponential backoff retries on stall and resets streak on recovery or foreground', async () => {
        syncMock.mockResolvedValue({ flushed: 0, failed: 0, pulled: 0, stalled: true });
        const stop = startSyncTriggers();
        await flushMicrotasks();
        expect(syncMock).toHaveBeenCalledTimes(1);

        // First stall → retries after BACKOFF_BASE_MS (5s).
        await vi.advanceTimersByTimeAsync(BACKOFF_BASE_MS - 1);
        expect(syncMock).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(syncMock).toHaveBeenCalledTimes(2);

        // Second consecutive stall → retries after 2 * BACKOFF_BASE_MS (10s).
        await vi.advanceTimersByTimeAsync(BACKOFF_BASE_MS * 2 - 1);
        expect(syncMock).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(1);
        expect(syncMock).toHaveBeenCalledTimes(3);

        // Explicit requestSync cancels any pending retry and recovers when not stalled.
        syncMock.mockResolvedValue({ flushed: 1, failed: 0, pulled: 2, stalled: false });
        requestSync();
        await flushMicrotasks();
        expect(syncMock).toHaveBeenCalledTimes(4);

        // No further retries scheduled after a clean pass.
        await vi.advanceTimersByTimeAsync(BACKOFF_BASE_MS * 10);
        expect(syncMock).toHaveBeenCalledTimes(4);

        stop();
    });
});
