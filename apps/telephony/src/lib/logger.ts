import { pino } from 'pino';
import { randomUUID } from 'node:crypto';

/**
 * pino logger for the telephony service. Single-line JSON to stdout —
 * Cloud Logging parses JSON natively, so structured fields are queryable
 * without any custom transport.
 *
 * Why pino: matches apps/core-api's choice — fast, JSON-first, no
 * ceremony around request-bound child loggers. apps/web uses Winston for
 * historical reasons; new services start on pino.
 *
 * Log level comes from `LOG_LEVEL` env (default: `info` in prod, `debug`
 * otherwise). Set `LOG_LEVEL=silent` in tests to suppress output.
 */

const isProduction = process.env.NODE_ENV === 'production';

export const logger = pino({
    level: process.env.LOG_LEVEL || (isProduction ? 'info' : 'debug'),
    base: {
        service: 'telephony',
    },
});

/**
 * Generate a request correlation ID. Used by the request-id middleware to
 * stamp each request and by the error handler to surface the same ID in
 * error responses for support correlation across service boundaries
 * (apps/web → telephony → core-api).
 */
export function correlationId(): string {
    return randomUUID();
}

export type Logger = typeof logger;
