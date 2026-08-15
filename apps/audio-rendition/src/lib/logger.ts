import { pino } from 'pino';

/**
 * pino logger. Single-line JSON to stdout — Cloud Logging parses JSON natively,
 * so structured fields are queryable without a custom transport.
 *
 * Matches the BFF's and telephony's choice; new services start on pino.
 *
 * Note there is deliberately **no `browser` block** here, unlike
 * `apps/telephony/src/lib/logger.ts`. That service runs in two runtimes and
 * needs its pino output reassembled on workerd. This one cannot: it spawns a
 * subprocess, which is the whole reason it stays on Cloud Run. If this file
 * ever grows a `browser` block, something has gone wrong upstream of it.
 */
export const logger = pino({
    level: process.env.LOG_LEVEL ?? (process.env.NODE_ENV === 'production' ? 'info' : 'debug'),
    base: { service: 'audio-rendition' },
    timestamp: pino.stdTimeFunctions.isoTime,
});
