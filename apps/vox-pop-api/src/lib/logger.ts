import { pino } from 'pino';
import { randomUUID } from 'node:crypto';

/**
 * pino logger for the Vox Pop BFF. Single-line JSON to stdout; Cloud Logging
 * parses the fields natively. Same shape across the stack — apps/telephony's
 * logger matches it; only the bound `service` name differs.
 *
 * Log level from `LOG_LEVEL` env (default: `info` in prod, `debug` otherwise).
 * Set `LOG_LEVEL=silent` in tests.
 */

const isProduction = process.env.NODE_ENV === 'production';

export const logger = pino({
    level: process.env.LOG_LEVEL || (isProduction ? 'info' : 'debug'),
    base: {
        service: 'vox-pop-api',
    },
});

/** Generate a request correlation ID (used by the request-id middleware). */
export function correlationId(): string {
    return randomUUID();
}
