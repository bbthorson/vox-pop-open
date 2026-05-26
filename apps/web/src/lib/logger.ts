import { pino } from 'pino';
import { randomUUID } from 'node:crypto';

/**
 * pino logger for apps/web. Emits single-line JSON to stdout; Cloud Logging
 * parses JSON fields natively into the LogEntry payload, so structured fields
 * end up queryable without any custom transport. Mirrors the setup in
 * apps/core-api/src/lib/logger.ts so logs from both deployables share shape
 * (level, time, requestId, service, msg).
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
 * correlation. Aligned with core-api (full UUID) so IDs match across hops.
 */
export function correlationId(): string {
    return randomUUID();
}

/** Build a request-scoped child logger with the correlation ID pre-bound. */
export function childLogger(requestId: string, extra: Record<string, unknown> = {}) {
    return logger.child({ requestId, ...extra });
}

export type Logger = typeof logger;
export { logger };
export default logger;
