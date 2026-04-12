import winston from 'winston';
import { randomUUID } from 'crypto';

const isProduction = process.env.NODE_ENV === 'production';

/**
 * Structured logger for Vox Pop.
 * - Development: colorized human-readable output
 * - Production: JSON format for Cloud Logging ingestion
 */
const logger = winston.createLogger({
    level: process.env.LOG_LEVEL || 'info',
    format: winston.format.combine(
        winston.format.timestamp(),
        winston.format.json()
    ),
    defaultMeta: { service: 'vox-pop-web' },
    transports: [
        new winston.transports.Console({
            format: isProduction
                ? winston.format.combine(
                    winston.format.timestamp(),
                    winston.format.json()
                )
                : winston.format.combine(
                    winston.format.colorize(),
                    winston.format.simple()
                ),
        }),
    ],
});

/**
 * Generate a short correlation ID for request tracing.
 * Use the returned ID in all log calls within a single request lifecycle.
 */
export function correlationId(): string {
    return randomUUID().slice(0, 8);
}

export default logger;
