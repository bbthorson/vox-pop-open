import type { Context } from 'hono';

/**
 * Standard error envelope — mirrors `apps/core-api/src/lib/error-envelope.ts`.
 *
 * Both services share the same client surface (apps/web's `telephonyApi`,
 * apps/mobile's telephony-client.ts), so the response shape must stay
 * uniform with core-api's:
 *
 *   - Success: `{ success: true, data: T }`
 *   - Failure: `{ success: false, error: { message, code? }, requestId, ... }`
 *
 * Phase 4 of the envelope-standardization migration extends that
 * unification to apps/telephony.
 */

interface ErrorEnvelopeOptions {
    /** Stable, machine-readable error identifier. */
    code?: string;
    /** Zod issue list for validation failures. */
    issues?: unknown;
    /** Dev-only internals. Hidden in production. */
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
