import { pino } from 'pino';
import { randomUUID } from 'node:crypto';

/**
 * pino logger for the relationships service. Single-line JSON to stdout; Cloud
 * Logging parses the fields natively. Mirrors `apps/core-api/src/lib/logger.ts`
 * (only the bound `service` name differs).
 *
 * Log level from `LOG_LEVEL` env (default: `info` in prod, `debug` otherwise).
 * Set `LOG_LEVEL=silent` in tests.
 */

const isProduction = process.env.NODE_ENV === 'production';

export const logger = pino({
    level: process.env.LOG_LEVEL || (isProduction ? 'info' : 'debug'),
    base: {
        service: 'relationships',
    },
});

/** Generate a request correlation ID (used by the request-id middleware). */
export function correlationId(): string {
    return randomUUID();
}

/** Build a request-scoped child logger with the correlation ID pre-bound. */
export function childLogger(requestId: string, extra: Record<string, unknown> = {}) {
    return logger.child({ requestId, ...extra });
}

export type Logger = typeof logger;
