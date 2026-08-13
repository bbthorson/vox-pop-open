import type { Context } from 'hono';
import type { FeatureId } from 'shared/types/features';

/**
 * Standard error envelope — the canonical shape for this stack; apps/telephony
 * keeps an identical copy so both services answer the same clients uniformly.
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
    /**
     * Which paid feature a `TIER_REQUIRED` rejection was about, and the tier
     * that would unlock it. Together with `code` these form `TierRequiredError`
     * (`shared/types/features`) — the contract clients branch on to pick the
     * right upsell copy instead of echoing `message`.
     *
     * Mirrors apps/telephony's copy field-for-field. Two services answering the
     * same gate with different shapes would force every client to handle both,
     * which is worse than having no typed error at all.
     */
    feature?: FeatureId;
    requiredTier?: 'creator_pro';
}

interface ErrorEnvelopeBody {
    success: false;
    error: {
        message: string;
        code?: string;
        issues?: unknown;
        details?: unknown;
        feature?: FeatureId;
        requiredTier?: 'creator_pro';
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
    if (opts.feature !== undefined) error.feature = opts.feature;
    if (opts.requiredTier !== undefined) error.requiredTier = opts.requiredTier;
    return {
        success: false,
        error,
        requestId: c.get('requestId') ?? 'unknown',
    };
}

/**
 * Collapse an upstream (Antiphony) status to a route's DOCUMENTED error set:
 * pass through any status in `allowed`, map everything else to 502 — the honest
 * "our upstream failed" code. Keeps a relay handler's response within its
 * declared OpenAPI response codes instead of leaking undocumented upstream
 * statuses (403/404/500/…) through a lying `as` cast.
 */
export function narrowUpstreamStatus<T extends number>(
    status: number,
    allowed: readonly T[],
): T | 502 {
    return (allowed as readonly number[]).includes(status) ? (status as T) : 502;
}
