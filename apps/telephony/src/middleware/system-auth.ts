import type { MiddlewareHandler } from 'hono';
import { logger } from '../lib/logger.js';
import { errorEnvelope } from '../lib/error-envelope.js';

/**
 * Telephony system-auth middleware — verifies that the request comes
 * from a trusted sibling service (apps/web's SIP webhook proxy today;
 * future direct Twilio when PR-E4 retires the proxy).
 *
 * Mirrors `apps/core-api/src/middleware/system-auth.ts` — same
 * shared-secret bearer mechanism, same fail-closed semantics. Both
 * services read `SYSTEM_AUTH_TOKEN` from env (Secret Manager in prod).
 *
 * Constant-time comparison defends against timing side-channels.
 */

function constantTimeEqual(a: string, b: string): boolean {
    if (a.length !== b.length) {
        // Walk one full pass to keep the timing flat even on length
        // mismatch — defends against length-leak via response latency.
        let diff = 1;
        const len = Math.max(a.length, b.length);
        for (let i = 0; i < len; i++) {
            diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
        }
        return diff === 0 && false;
    }
    let diff = 0;
    for (let i = 0; i < a.length; i++) {
        diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    }
    return diff === 0;
}

function extractBearer(authHeader: string | undefined): string | null {
    if (!authHeader) return null;
    const prefix = 'Bearer ';
    if (!authHeader.startsWith(prefix)) return null;
    const token = authHeader.slice(prefix.length).trim();
    return token || null;
}

/**
 * Minimum acceptable length for SYSTEM_AUTH_TOKEN.
 * Mirrors apps/core-api/src/middleware/system-auth.ts — both services
 * share the same secret and must enforce the same strength floor.
 */
const SYSTEM_AUTH_TOKEN_MIN_LENGTH = 32;

export const requireSystemAuth = (): MiddlewareHandler => {
    return async (c, next) => {
        const expected = process.env.SYSTEM_AUTH_TOKEN;
        if (!expected || expected.trim().length === 0) {
            logger.error(
                { requestId: c.get('requestId') },
                '[system-auth] SYSTEM_AUTH_TOKEN env var is unset; refusing',
            );
            return c.json(errorEnvelope(c, 'System auth not configured'), 503);
        }

        if (expected.trim().length < SYSTEM_AUTH_TOKEN_MIN_LENGTH) {
            logger.error(
                {
                    requestId: c.get('requestId'),
                    minLength: SYSTEM_AUTH_TOKEN_MIN_LENGTH,
                    actualLength: expected.trim().length,
                },
                '[system-auth] SYSTEM_AUTH_TOKEN is too short; refusing (rotate to ≥32 chars)',
            );
            return c.json(errorEnvelope(c, 'System auth misconfigured'), 503);
        }

        const presented = extractBearer(c.req.header('authorization'));
        if (!presented) {
            return c.json(errorEnvelope(c, 'System authentication required'), 401);
        }

        if (!constantTimeEqual(presented, expected)) {
            logger.warn(
                {
                    requestId: c.get('requestId'),
                    method: c.req.method,
                    url: c.req.path,
                },
                '[system-auth] token mismatch',
            );
            return c.json(errorEnvelope(c, 'Invalid system credentials'), 401);
        }

        return next();
    };
};
