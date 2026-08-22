import { pino } from 'pino';

/**
 * pino logger for apps/web. Emits single-line JSON to stdout; Cloud Logging
 * parses JSON fields natively into the LogEntry payload, so structured fields
 * end up queryable without any custom transport. Mirrors the setup in
 * `apps/vox-pop-api/src/lib/logger.ts` so logs from both deployables share
 * shape (level, time, requestId, service, msg).
 *
 * Level defaults to `info` (preserves pre-pino behavior); set `LOG_LEVEL=silent`
 * in tests to suppress output.
 */

const logger = pino({
    level: process.env.LOG_LEVEL || 'info',
    base: {
        service: 'vox-pop-web',
    },
});

/**
 * Generate a request correlation ID. Used in withErrorHandler and other
 * server-side request paths to stamp logs with a stable ID for support
 * correlation. Aligned with the BFF (full UUID) so IDs match across hops.
 *
 * Uses the Web Crypto global rather than `node:crypto`. This module is reached
 * from `server-proxy-timing.ts`, which `apps/web/src/instrumentation.ts` imports
 * — and Next compiles instrumentation for the edge runtime as well as Node,
 * where a `node:` scheme import is unresolvable and fails the build. The global
 * is present in Node 18+, the Next edge runtime, and Cloudflare Workers (which
 * matters because this package is also shared with apps/public), and
 * `crypto.randomUUID()` returns the same v4 UUID string.
 */
export function correlationId(): string {
    return crypto.randomUUID();
}

export default logger;
