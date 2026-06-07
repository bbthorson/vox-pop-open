import type { Context } from 'hono';

/**
 * Standard error envelope — identical to `apps/core-api/src/lib/error-envelope.ts`.
 *
 *   - Success: `{ success: true, data: T }`
 *   - Failure: `{ success: false, error: { message, code? }, requestId, ... }`
 *
 * Use `errorEnvelope(c, ...)` everywhere instead of hand-rolling the shape.
 */

interface ErrorEnvelopeOptions {
    /** Stable, machine-readable error identifier. */
    code?: string;
    /** Zod issue list for validation failures. */
    issues?: unknown;
    /** Dev-only internals (stack snippet, etc.). Hidden in production. */
    details?: unknown;
}

export interface ErrorEnvelopeBody {
    success: false;
    error: {
        message: string;
        code?: string;
        issues?: unknown;
        details?: unknown;
    };
    requestId: string;
}

export function errorEnvelope(
    c: Context,
    message: string,
    opts: ErrorEnvelopeOptions = {},
): ErrorEnvelopeBody {
    const error: ErrorEnvelopeBody['error'] = { message };
    if (opts.code !== undefined) error.code = opts.code;
    if (opts.issues !== undefined) error.issues = opts.issues;
    if (opts.details !== undefined) error.details = opts.details;
    return {
        success: false,
        error,
        requestId: c.get('requestId') ?? 'unknown',
    };
}
