import type { ErrorHandler } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';
import { ServiceError } from 'shared/errors';
import { logger } from '../lib/logger.js';
import { errorEnvelope } from '../lib/error-envelope.js';

/**
 * Hono error handler — mirrors the BFF's handler
 * (`apps/vox-pop-api/src/middleware/error-handler.ts`) so logs and
 * response shapes are uniform across the two services. apps/web's
 * client reads `body.error.message`, so the wire shape must match.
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
 * (caller → telephony → the BFF).
 *
 * Response shape (Phase 4 of envelope standardization):
 *   { success: false, error: { message, code? }, requestId, ... }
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

    // Uncaught ZodError is an internal/upstream schema mismatch, not a client
    // 400 (routes validate inputs via .safeParse()). Log issues internally and
    // never leak them to callers.
    if (error instanceof z.ZodError) {
        logger.error({ ...meta, issues: error.issues }, 'internal schema mismatch (ZodError outside request validation)');
        return c.json(errorEnvelope(c, 'Internal Server Error', { code: 'internal_error' }), 500);
    }

    if (
        error instanceof SyntaxError ||
        (error instanceof Error && error.message === 'Malformed JSON in request body')
    ) {
        logger.warn({ ...meta, message: error.message }, 'invalid json body');
        return c.json(errorEnvelope(c, 'Invalid JSON body', { code: 'validation_failed' }), 400);
    }

    const isDev = process.env.NODE_ENV === 'development';
    const err = error instanceof Error ? error : new Error(String(error));
    logger.error({ ...meta, error: err.message, stack: err.stack }, 'unhandled api error');
    return c.json(
        errorEnvelope(c, 'Internal Server Error', {
            code: 'internal_error',
            ...(isDev ? { details: err.message } : {}),
        }),
        500,
    );
};
