import type { MiddlewareHandler } from 'hono';
import { correlationId } from '../lib/logger.js';

/**
 * Request-ID middleware. Reads inbound `X-Request-ID` if present (so a caller
 * with correlation can propagate it across the origin boundary); else mints a
 * fresh UUID. Stamps the response + `c.var.requestId`. Mirrors
 * `apps/core-api/src/middleware/request-id.ts`.
 */

declare module 'hono' {
    interface ContextVariableMap {
        requestId: string;
    }
}

export const requestId = (): MiddlewareHandler => {
    return async (c, next) => {
        const inbound = c.req.header('x-request-id');
        const id = inbound && inbound.trim() ? inbound.trim() : correlationId();
        c.set('requestId', id);
        c.header('X-Request-ID', id);
        await next();
    };
};
