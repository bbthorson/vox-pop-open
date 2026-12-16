import { describe, it, expect, vi } from 'vitest';
import { Hono } from 'hono';
import { z } from 'zod';
import { ServiceError } from 'shared/errors';
import { errorHandler } from './error-handler.js';

vi.mock('../lib/logger.js', () => ({
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

function appWith(err: unknown) {
    const app = new Hono();
    app.onError(errorHandler);
    app.get('/boom', () => {
        throw err;
    });
    return app;
}

describe('telephony errorHandler', () => {
    it('preserves ServiceError status, code, and details', async () => {
        const res = await appWith(new ServiceError('Denied', 403, { tier: 'pro' }, 'TIER_REQUIRED')).request('/boom');
        expect(res.status).toBe(403);
        const body = await res.json();
        expect(body.success).toBe(false);
        expect(body.error).toEqual({ message: 'Denied', code: 'TIER_REQUIRED', details: { tier: 'pro' } });
    });

    it('maps uncaught ZodError to 500 internal_error without leaking issues', async () => {
        const bad = z.object({ internalCol: z.string() }).safeParse({ internalCol: 42 });
        expect(bad.success).toBe(false);
        if (bad.success) return;

        const res = await appWith(bad.error).request('/boom');
        expect(res.status).toBe(500);
        const body = await res.json();
        expect(body.success).toBe(false);
        expect(body.error).toEqual({ message: 'Internal Server Error', code: 'internal_error' });
        expect(body.issues).toBeUndefined();
    });

    it('maps SyntaxError to 400 validation_failed', async () => {
        const res = await appWith(new SyntaxError('Unexpected token')).request('/boom');
        expect(res.status).toBe(400);
        const body = await res.json();
        expect(body.success).toBe(false);
        expect(body.error).toEqual({ message: 'Invalid JSON body', code: 'validation_failed' });
    });

    it('maps unknown errors to 500 internal_error', async () => {
        const res = await appWith(new Error('kaboom')).request('/boom');
        expect(res.status).toBe(500);
        const body = await res.json();
        expect(body.success).toBe(false);
        expect(body.error).toEqual({ message: 'Internal Server Error', code: 'internal_error' });
    });
});
