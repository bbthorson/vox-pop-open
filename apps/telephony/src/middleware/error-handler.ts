import type { ErrorHandler } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';
import { ServiceError } from 'shared/errors';
import { logger } from '../lib/logger.js';

/**
 * Hono error handler — mirrors apps/core-api's handler so logs and
 * response shapes are uniform across the two services. apps/web's
 * client error-parsing branches on `status` + `message` only, so as
 * long as the wire shape matches, callers don't need to differentiate.
 *
 * Error mapping priority:
 *   1. `ServiceError` subclasses (incl. `NotFoundError`, `ForbiddenError`,
 *      etc.) — typed domain errors with HTTP status.
 *   2. `z.ZodError` — uncaught Zod throws (when a route uses `.parse()`
 *      instead of `.safeParse()`). Routes that shape their own 400
 *      responses don't reach here.
 *   3. Unknown — anything else becomes a 500; stack hidden in production.
 *
 * Every response carries `requestId` for cross-service log correlation
 * (apps/web → telephony → core-api).
 */

export const errorHandler: ErrorHandler = (error, c) => {
    const requestId = c.get('requestId') ?? 'unknown';
    const meta = {
        requestId,
        method: c.req.method,
        url: c.req.path,
    };

    if (error instanceof ServiceError) {
        logger.warn({ ...meta, status: error.status, message: error.message }, 'service error');
        return c.json(
            {
                status: 'error',
                message: error.message,
                requestId,
                ...(error.details ? { details: error.details } : {}),
            },
            error.status as ContentfulStatusCode,
        );
    }

    if (error instanceof z.ZodError) {
        logger.warn({ ...meta, issues: error.issues }, 'validation error');
        return c.json(
            {
                status: 'error',
                message: 'Validation Error',
                requestId,
                issues: error.issues,
            },
            400,
        );
    }

    const isDev = process.env.NODE_ENV === 'development';
    const err = error instanceof Error ? error : new Error(String(error));
    logger.error({ ...meta, error: err.message, stack: err.stack }, 'unhandled api error');
    return c.json(
        {
            status: 'error',
            message: 'Internal Server Error',
            requestId,
            ...(isDev ? { details: err.message } : {}),
        },
        500,
    );
};
