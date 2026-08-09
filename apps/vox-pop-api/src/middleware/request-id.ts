import type { MiddlewareHandler } from 'hono';
import { correlationId } from '../lib/logger.js';

/**
 * Request-ID middleware. Reads inbound `X-Request-ID` if present (so a caller
 * with correlation can propagate it across the origin boundary) — but only if
 * the value passes the validation below. Otherwise mints a fresh UUID. Stamps
 * the response + `c.var.requestId`. Ported from the deleted `apps/core-api`
 * (Stream 4 E2).
 *
 * Validation (ported from apps/telephony's copy, which has carried it since
 * PR-E2 — this middleware accepted any non-empty value until then):
 *   - Length ≤ 64 chars. UUIDs are 36; the headroom admits short custom IDs
 *     from other services without admitting log-bloat payloads.
 *   - Charset `[A-Za-z0-9_-]`. UUIDs and same-shaped custom IDs match.
 *     Whitespace, control characters and structural punctuation (quotes,
 *     braces, slashes) are rejected — this ID is stamped into every log line
 *     for the request, so an attacker-shaped value is a log-injection vector
 *     against any sink that doesn't escape as strictly as pino.
 *
 * Invalid inbound IDs are replaced with a fresh UUID rather than rejected with
 * a 4xx: the request still gets correlation, the malicious payload never
 * reaches the logs, and a caller with a merely unusual ID format isn't broken.
 */

declare module 'hono' {
    interface ContextVariableMap {
        requestId: string;
    }
}

const VALID_REQUEST_ID = /^[A-Za-z0-9_-]{1,64}$/;

export const requestId = (): MiddlewareHandler => {
    return async (c, next) => {
        const inbound = c.req.header('x-request-id')?.trim();
        const id = inbound && VALID_REQUEST_ID.test(inbound) ? inbound : correlationId();
        c.set('requestId', id);
        c.header('X-Request-ID', id);
        await next();
    };
};
