import type { ErrorHandler } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';
import { ServiceError } from 'shared/errors';
import { logger } from '../lib/logger.js';
import { errorEnvelope } from '../lib/error-envelope.js';
import type { ErrorCode } from '../lib/error-codes.js';

/**
 * Hono error handler — ported from the deleted `apps/core-api` (Stream 4 E2);
 * apps/telephony's handler mirrors this one so the wire shape stays uniform.
 *
 * Mapping priority: (1) `ServiceError` subclasses → their HTTP status;
 * (2) `z.ZodError` → 400; (3) `SyntaxError`/malformed JSON → 400; (4) unknown
 * → 500 (internals hidden in production). Every response carries the
 * `requestId` correlation id.
 */
export const errorHandler: ErrorHandler = (error, c) => {
    const requestId = c.get('requestId') ?? 'unknown';
    const meta = {
        requestId,
        method: c.req.method,
        url: c.req.path,
    };

    if (error instanceof ServiceError) {
        logger.warn({ ...meta, status: error.status, code: error.code, message: error.message }, 'service error');
        return c.json(
            errorEnvelope(c, error.message, {
                ...(error.code !== undefined ? { code: error.code } : {}),
                ...(error.details !== undefined ? { details: error.details } : {}),
            }),
            error.status as ContentfulStatusCode,
        );
    }

    if (error instanceof z.ZodError) {
        logger.warn({ ...meta, issues: error.issues }, 'validation error');
        return c.json(errorEnvelope(c, 'Validation Error', { code: 'validation_failed' satisfies ErrorCode, issues: error.issues }), 400);
    }

    if (
        error instanceof SyntaxError ||
        (error instanceof Error && error.message === 'Malformed JSON in request body')
    ) {
        logger.warn({ ...meta, message: error.message }, 'invalid json body');
        return c.json(errorEnvelope(c, 'Invalid JSON body', { code: 'validation_failed' satisfies ErrorCode }), 400);
    }

    const isDev = process.env.NODE_ENV === 'development';
    const err = error instanceof Error ? error : new Error(String(error));
    logger.error({ ...meta, error: err.message, stack: err.stack }, 'unhandled api error');
    return c.json(
        errorEnvelope(c, 'Internal Server Error', {
            code: 'internal_error' satisfies ErrorCode,
            ...(isDev ? { details: err.message } : {}),
        }),
        500,
    );
};
