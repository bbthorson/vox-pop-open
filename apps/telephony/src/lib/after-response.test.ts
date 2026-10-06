import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import { deferFor } from './after-response.js';

const executionCtx = (waitUntil: (p: Promise<unknown>) => void) => ({
    waitUntil,
    passThroughOnException: () => undefined,
    props: {},
});

describe('deferFor', () => {
    it('hands deferred work to waitUntil on a Worker', async () => {
        const waitUntil = vi.fn();
        const app = new Hono();
        app.get('/', (c) => {
            deferFor(c)(Promise.resolve('sent'));
            return c.text('ok');
        });

        await app.request('/', {}, undefined, executionCtx(waitUntil));

        await expect(waitUntil.mock.calls[0]![0]).resolves.toBe('sent');
    });

    it('never hands waitUntil a promise that can reject', async () => {
        const waitUntil = vi.fn();
        const app = new Hono();
        app.get('/', (c) => {
            deferFor(c)(Promise.reject(new Error('twilio down')));
            return c.text('ok');
        });

        await app.request('/', {}, undefined, executionCtx(waitUntil));

        await expect(waitUntil.mock.calls[0]![0]).resolves.toBeUndefined();
    });

    it('is a no-op off the Worker, where there is no execution context', async () => {
        const app = new Hono();
        app.get('/', (c) => {
            deferFor(c)(Promise.resolve());
            return c.text('ok');
        });

        expect((await app.request('/')).status).toBe(200);
    });
});
