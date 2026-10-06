import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import { runAfterResponse } from './after-response.js';

describe('runAfterResponse', () => {
    it('hands the work to waitUntil when the runtime provides an execution context', async () => {
        const waitUntil = vi.fn();
        const app = new Hono();
        app.get('/', (c) => {
            runAfterResponse(c, Promise.resolve('done'));
            return c.text('ok');
        });

        await app.request('/', {}, undefined, { waitUntil, passThroughOnException: () => undefined, props: {} });

        expect(waitUntil).toHaveBeenCalledTimes(1);
        await expect(waitUntil.mock.calls[0]![0]).resolves.toBe('done');
    });

    it('never hands waitUntil a promise that can reject', async () => {
        const waitUntil = vi.fn();
        const app = new Hono();
        app.get('/', (c) => {
            runAfterResponse(c, Promise.reject(new Error('push failed')));
            return c.text('ok');
        });

        await app.request('/', {}, undefined, { waitUntil, passThroughOnException: () => undefined, props: {} });

        await expect(waitUntil.mock.calls[0]![0]).resolves.toBeUndefined();
    });

    it('does not throw off the Worker, where there is no execution context', async () => {
        const work = vi.fn().mockResolvedValue(undefined);
        const app = new Hono();
        app.get('/', (c) => {
            runAfterResponse(c, work());
            return c.text('ok');
        });

        const res = await app.request('/');

        expect(res.status).toBe(200);
        expect(work).toHaveBeenCalledTimes(1);
    });
});
