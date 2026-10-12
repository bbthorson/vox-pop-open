import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Hono } from 'hono';

/**
 * The local-stack opt-out in `rateLimit()`.
 *
 * The limiter's own behaviour is covered against PGlite in
 * `rate-limit-store.test.ts` and through the routes. What this file pins is the
 * escape hatch the Playwright stack uses: it must open ONLY when both
 * `VOXPOP_LOCAL_DEV` and `VOXPOP_DISABLE_RATE_LIMIT` are set and the process is
 * not production. Any other combination has to leave the limit in force.
 */

const hit = vi.fn(async () => false); // every request over the limit

vi.mock('../lib/ports/bindings.js', () => ({ rateLimitStore: { hit } }));

process.env.LOG_LEVEL = 'silent';

const { rateLimit } = await import('./rate-limit.js');
const { requestId } = await import('./request-id.js');

function app() {
    const a = new Hono();
    a.use('*', requestId());
    a.get('/x', rateLimit({ limit: 1, windowMs: 60_000, bucket: 'test' }), (c) => c.json({ success: true, data: null }));
    return a;
}

const ENV_KEYS = ['VOXPOP_LOCAL_DEV', 'VOXPOP_DISABLE_RATE_LIMIT', 'NODE_ENV'] as const;
let saved: Record<string, string | undefined>;

beforeEach(() => {
    saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
    for (const k of ENV_KEYS) delete process.env[k];
    hit.mockClear();
});

afterEach(() => {
    for (const k of ENV_KEYS) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
    }
});

describe('rateLimit — local-stack opt-out', () => {
    it('enforces the limit by default', async () => {
        expect((await app().request('/x')).status).toBe(429);
    });

    it('skips the limiter on the local stack with the flag set', async () => {
        process.env.VOXPOP_LOCAL_DEV = 'true';
        process.env.VOXPOP_DISABLE_RATE_LIMIT = 'true';

        expect((await app().request('/x')).status).toBe(200);
        expect(hit).not.toHaveBeenCalled();
    });

    it('ignores the flag off the local stack', async () => {
        process.env.VOXPOP_DISABLE_RATE_LIMIT = 'true';
        expect((await app().request('/x')).status).toBe(429);
    });

    it('keeps limiting on a plain dev:stack, which does not set the flag', async () => {
        process.env.VOXPOP_LOCAL_DEV = 'true';
        expect((await app().request('/x')).status).toBe(429);
    });

    it('ignores both variables in production', async () => {
        process.env.NODE_ENV = 'production';
        process.env.VOXPOP_LOCAL_DEV = 'true';
        process.env.VOXPOP_DISABLE_RATE_LIMIT = 'true';

        expect((await app().request('/x')).status).toBe(429);
    });
});
