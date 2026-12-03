// src/lib/api/withErrorHandler.ts

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { ServiceError } from 'shared/errors';
import logger, { correlationId } from './logger';

// Define a generic type for our API handlers.
// Returns the WHATWG `Response`, not `NextResponse`: a Next route handler may
// return either, and the narrower type meant a handler that returned anything
// built without `next/server` — such as the standard `Response` now produced by
// rateLimit() — failed to type-check.
type ApiHandler<TContext> = (
  req: NextRequest,
  context: TContext
) => Promise<Response> | Response;

/**
 * A higher-order function to wrap API route handlers with centralized error handling.
 * Catches errors thrown by handlers and maps them to standardized JSON responses.
 *
 * Error handling priority:
 * 1. ServiceError subclasses (typed errors with HTTP status) — preferred pattern
 * 2. Zod validation errors (from safeParse throw-through)
 * 3. Unknown errors → 500
 *
 * @param handler - The API route handler function to wrap.
 * @returns A new function that handles errors and executes the original handler.
 */
export function withErrorHandler<TContext = unknown>(handler: ApiHandler<TContext>) {
  return async (
    req: NextRequest,
    context: TContext
  ) => {
    try {
      return await handler(req, context);
    } catch (error) {
      const reqId = correlationId();
      const meta = { requestId: reqId, method: req.method, url: req.nextUrl.pathname };

      // 1. Typed service errors — the preferred pattern.
      //    Each ServiceError subclass carries its own HTTP status code.
      if (error instanceof ServiceError) {
        logger.warn({ ...meta, status: error.status, message: error.message }, 'Service error');
        return NextResponse.json(
          {
            error: {
              code: error.name,
              message: error.message,
              ...(error.details ? { details: error.details } : {}),
            },
            requestId: reqId,
          },
          { status: error.status }
        );
      }

      // 2. Zod validation errors (thrown via schema.parse() instead of safeParse)
      if (error instanceof z.ZodError) {
        logger.warn({ ...meta, issues: error.issues }, 'Validation error');
        return NextResponse.json(
          {
            error: { code: 'VALIDATION_ERROR', message: 'Validation Error', issues: error.issues },
            requestId: reqId,
          },
          { status: 400 }
        );
      }

      // 3. Unknown errors — never leak internals in production.
      const isDev = process.env.NODE_ENV === 'development';
      const err = error instanceof Error ? error : new Error(String(error));
      logger.error({ ...meta, error: err.message, stack: err.stack }, 'Unhandled API error');
      return NextResponse.json(
        {
          error: {
            code: 'INTERNAL_ERROR',
            message: 'Internal Server Error',
            ...(isDev ? { details: err.message } : {}),
          },
          requestId: reqId,
        },
        { status: 500 }
      );
    }
  };
}
