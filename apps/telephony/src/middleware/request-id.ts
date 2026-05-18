import type { MiddlewareHandler } from 'hono';
import { correlationId } from '../lib/logger.js';

/**
 * Request-ID middleware. Reads inbound `X-Request-ID` if present (so
 * callers propagating correlation across origin boundaries are honored)
 * — but only if the inbound value matches a safe character set and
 * length. Otherwise mints a fresh UUID. Stamps on the response header
 * and on `c.var.requestId` for handlers + the error middleware.
 *
 * Validation:
 *   - Length ≤ 64 chars (UUIDs are 36; headroom for short custom IDs
 *     from other services without admitting log-bloat payloads).
 *   - Charset: `[A-Za-z0-9_-]`. UUIDs match. Custom IDs in the same
 *     shape match. Whitespace, control characters, structural
 *     punctuation (slashes, braces) — all rejected. Blocks
 *     log-injection / header-manipulation via malformed correlation
 *     IDs.
 *
 * Invalid inbound IDs are silently replaced with a freshly minted
 * UUID — the request still gets correlation, and the malicious payload
 * never enters the log lines.
 *
 * Cross-service correlation: apps/web RSC fetch → telephony →
 * core-api. Each hop should keep the same ID. apps/web's outbound
 * fetches add `X-Request-ID: <web-side correlation>`; telephony's
 * outbound HTTP to core-api (when added in PR-E3+) MUST forward the
 * inbound ID so Cloud Logging can join the three log streams.
 *
 * Note: apps/core-api's request-id middleware has the same accept-any
 * shape and needs the same backport — flagged in the PR-E2 review
 * cycle.
 */

const VALID_REQUEST_ID = /^[A-Za-z0-9_-]{1,64}$/;

declare module 'hono' {
    interface ContextVariableMap {
        requestId: string;
    }
}

export const requestId = (): MiddlewareHandler => {
    return async (c, next) => {
        const inbound = c.req.header('x-request-id')?.trim();
        const id = inbound && VALID_REQUEST_ID.test(inbound)
            ? inbound
            : correlationId();
        c.set('requestId', id);
        c.header('X-Request-ID', id);
        await next();
    };
};
