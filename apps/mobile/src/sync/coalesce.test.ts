import { describe, it, expect } from 'vitest';
import { coalesce } from './coalesce';

/**
 * The concurrency rule behind `sync()`.
 *
 * Both halves are failure modes with teeth: overlapping passes double-POST the
 * same outbox rows, and a caller who is fobbed off with an already-running pass
 * has their write silently deferred to the next foreground. Neither shows up in
 * a manual test, because both need a second trigger to land inside the window
 * of the first.
 */

/** A run that resolves only when told to, so the window can be held open. */
function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

function scriptedRunner() {
    const gates: ReturnType<typeof deferred<number>>[] = [];
    let started = 0;
    let concurrent = 0;
    let maxConcurrent = 0;

    const run = () => {
        started += 1;
        concurrent += 1;
        maxConcurrent = Math.max(maxConcurrent, concurrent);
        const gate = deferred<number>();
        gates.push(gate);
        return gate.promise.finally(() => {
            concurrent -= 1;
        });
    };

    return {
        run,
        gates,
        get started() {
            return started;
        },
        get maxConcurrent() {
            return maxConcurrent;
        },
    };
}

/** Let every pending microtask settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('coalesce', () => {
    it('never runs two passes at once', async () => {
        const runner = scriptedRunner();
        const request = coalesce(runner.run);

        request();
        request();
        request();
        await settle();

        expect(runner.maxConcurrent).toBe(1);
        expect(runner.started).toBe(1);
    });

    it('owes a caller who arrived mid-pass a pass that starts after them', async () => {
        // The post-write trigger's whole correctness: the running pass may have
        // read the outbox before this caller's row existed.
        const runner = scriptedRunner();
        const request = coalesce(runner.run);

        request();
        await settle();
        expect(runner.started).toBe(1);

        request();
        runner.gates[0].resolve(1);
        await settle();

        expect(runner.started).toBe(2);
        expect(runner.maxConcurrent).toBe(1);
    });

    it('collapses many mid-pass callers into one follow-up', async () => {
        // Five writes queued during one pass want the same thing — a fresh look
        // — not five passes.
        const runner = scriptedRunner();
        const request = coalesce(runner.run);

        request();
        await settle();
        for (let i = 0; i < 5; i += 1) request();
        runner.gates[0].resolve(1);
        await settle();

        expect(runner.started).toBe(2);
    });

    it('resolves a mid-pass caller with the follow-up, not the pass they missed', async () => {
        const runner = scriptedRunner();
        const request = coalesce(runner.run);

        const first = request();
        await settle();
        const second = request();

        runner.gates[0].resolve(1);
        await settle();
        runner.gates[1].resolve(2);

        // Both callers await the same driver, which returns the LAST pass's
        // result — so the mid-pass caller never sees a verdict that predates it.
        await expect(first).resolves.toBe(2);
        await expect(second).resolves.toBe(2);
    });

    it('chains a follow-up requested during the follow-up', async () => {
        const runner = scriptedRunner();
        const request = coalesce(runner.run);

        request();
        await settle();
        request();
        runner.gates[0].resolve(1);
        await settle();

        // Now inside pass 2 — a write landing here must earn pass 3.
        request();
        runner.gates[1].resolve(2);
        await settle();

        expect(runner.started).toBe(3);
        expect(runner.maxConcurrent).toBe(1);
    });

    it('starts fresh after the queue drains', async () => {
        const runner = scriptedRunner();
        const request = coalesce(runner.run);

        request();
        runner.gates[0].resolve(1);
        await settle();

        request();
        await settle();

        expect(runner.started).toBe(2);
    });

    it('does not wedge when a pass rejects', async () => {
        // `sync()` is built never to reject, but a coalescer that latched on a
        // rejection would turn one unexpected throw into a permanently dead
        // sync engine — the failure would be silent and total.
        const runner = scriptedRunner();
        const request = coalesce(runner.run);

        const first = request();
        runner.gates[0].reject(new Error('boom'));
        await expect(first).rejects.toThrow('boom');

        const second = request();
        runner.gates[1].resolve(7);
        await expect(second).resolves.toBe(7);
    });
});
