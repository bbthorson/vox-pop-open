import type { Context, MiddlewareHandler } from 'hono';
import { TIER_REQUIRED, type FeatureId } from 'shared/types/features';
import { errorEnvelope } from '../lib/error-envelope.js';
import { logger } from '../lib/logger.js';
import { tagEffect } from '../lib/route-effects.js';
import {
    loadUserProfile,
} from '../lib/ports/bindings.js';

/**
 * The BFF's tier gate — twin of `requireCreatorPro()` in
 * [`apps/telephony/src/middleware/verified-user.ts`](../../../telephony/src/middleware/verified-user.ts).
 *
 * ## Why a twin rather than a shared module
 *
 * The two services resolve the viewer differently and cannot share the resolver.
 * Telephony has no data layer of its own, so it asks the BFF over HTTP who a
 * bearer belongs to and caches the answer on the request context. The BFF *is* that authority — it verifies the session itself
 * and reads Postgres directly. What they must share is the **answer shape**,
 * and they do: both emit `TierRequiredError` from `shared/types/features`, built
 * from the same `TIER_REQUIRED` constant and the same `FeatureId` enum.
 *
 * That is the invariant worth protecting. Two gates that answer differently are
 * worse than one gate, because a client then has to implement two upsell paths
 * and will get one of them wrong. `require-tier.test.ts` asserts this
 * service's 403 body parses against `TierRequiredErrorSchema`, which is the
 * same assertion telephony's suite makes.
 *
 * ## Mount order
 *
 * AFTER `requireAuth()`, which supplies `viewerUid`. Reading the tier from
 * anything the caller sent would defeat the point — the caller would simply
 * send `creator_pro`.
 *
 * ## Fails closed, twice over
 *
 *   - No `viewerUid` on the context means `requireAuth()` didn't run. That is a
 *     programmer error, and the honest response is 401 rather than a guess:
 *     this middleware is what stands between an anonymous request and a bill.
 *   - A missing profile, a legacy doc with no `tier`, or an unparseable one all
 *     normalise to `'free'` — `ProfileViewSelfSchema.tier` carries
 *     `.default('free')` precisely so no read site has to remember the rule.
 *
 * ## What it deliberately does not do
 *
 * It does not cache. A tier is read once per gated request, which is one extra
 * database read on routes that are already doing several — and a cached tier is
 * how a just-upgraded account keeps seeing an upsell. Revisit if a gate ever
 * lands on a hot read path; today every gated route is a write.
 */
/**
 * Per-gate refusal copy.
 *
 * The whole reason `TierRequiredError` carries a `feature` id is so a client can
 * render the right upsell rather than one generic message — but the server's
 * `message` is also the fallback for any client that hasn't implemented the
 * branch yet (and for `curl`). So it is per-feature here too.
 *
 * Keyed by `FeatureId`, so adding a gated feature to the enum without giving it
 * copy is a type error rather than a blank string in production. Only features
 * this service actually gates need an entry; the rest resolve through the
 * `Record` type but are never reachable — telephony owns its own copy for the
 * phone-ingress pair.
 */
const UPSELL_COPY: Record<FeatureId, string> = {
    'telephony.call-forwarding':
        'Phone forwarding is a Creator Pro feature. Upgrade to route calls into your Vox Pop inbox.',
    'telephony.dedicated-numbers':
        'A dedicated hotline is a Creator Pro feature. Upgrade to get your own number for listeners to call.',
    'enrichment.ai-metadata':
        'AI summaries and insights are a Creator Pro feature. Upgrade to get sentiment, energy, and tags on every reply.',
    'audio.voice-isolation':
        'Noise removal is a Creator Pro feature. Upgrade to strip background noise and room echo from your prompts.',
    'organizations.create':
        'Organizations are a Creator Pro feature. Upgrade to share an inbox with your team.',
    'mobile.capture-all-calling':
        'Capture-all calling is a Creator Pro feature. Upgrade to turn every missed call into a screened voicemail.',
    'mobile.scheduled-callbacks':
        'Scheduled callbacks are a Creator Pro feature. Upgrade to have Vox Pop bridge the call for you.',
};

/**
 * The check itself, for a gate that depends on the request BODY rather than
 * the route. Returns the refusal to send (status + envelope), or `null` to
 * proceed.
 *
 * `requireCreatorPro()` covers the common case — every request to the route
 * spends. Some routes only spend when the caller opts in: `POST /prompts`
 * costs a denoise pass only when the body asks for `processing.denoise`, and
 * refusing the whole route for a free account would lock them out of prompt
 * creation, which is free by policy. Those routes call this after parsing.
 *
 * Returns data rather than a `Response` so an OpenAPI route can `c.json()` it
 * against its own declared statuses without a cast. Same resolver, same
 * fail-closed rules, same 403 body as the middleware — the middleware is this
 * function plus `next()`.
 */
export const checkCreatorPro = async (
    c: Context,
    feature: FeatureId,
): Promise<{ status: 401 | 403; body: ReturnType<typeof errorEnvelope> } | null> => {
    const uid = c.get('viewerUid') as string | null | undefined;
    if (!uid) {
        // Programmer error: requireAuth() didn't run first, or ran and let
        // an anonymous request through. Refuse rather than assume.
        return { status: 401, body: errorEnvelope(c, 'Authentication required') };
    }

    const profile = await loadUserProfile(uid);
    // A signed-in user with no profile doc is mid-onboarding, not paid.
    const tier = profile?.tier ?? 'free';

    if (tier !== 'creator_pro') {
        logger.info(
            { uid, feature, tier, requestId: c.get('requestId') },
            '[require-tier] refused — feature requires creator_pro',
        );
        return {
            status: 403,
            body: errorEnvelope(c, UPSELL_COPY[feature], {
                code: TIER_REQUIRED,
                feature,
                requiredTier: 'creator_pro',
            }),
        };
    }

    return null;
};

export const requireCreatorPro = (feature: FeatureId): MiddlewareHandler => {
    return tagEffect(async (c, next) => {
        const refusal = await checkCreatorPro(c, feature);
        if (refusal) return c.json(refusal.body, refusal.status);
        return next();
    }, { kind: 'tier-required', tier: 'creator_pro', feature });
};
