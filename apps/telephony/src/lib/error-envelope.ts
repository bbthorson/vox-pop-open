import type { Context } from 'hono';
import type { FeatureId } from 'shared/types/features';

/**
 * Standard error envelope — mirrors `apps/vox-pop-api/src/lib/error-envelope.ts`.
 *
 * Telephony and the BFF share the same client surface (`telephonyApi` in
 * `packages/bff-client`), so the response shape must stay uniform with the BFF's:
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
    /**
     * Which paid feature a `TIER_REQUIRED` rejection was about, and the tier
     * that would unlock it. Together with `code` these form `TierRequiredError`
     * (`shared/types/features`) — the contract clients branch on to pick the
     * right upsell copy instead of echoing `message`.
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
