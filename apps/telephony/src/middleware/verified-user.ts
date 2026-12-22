import type { MiddlewareHandler } from 'hono';
import { TIER_REQUIRED, type FeatureId } from 'shared/types/features';
import { resolveViewer } from '../lib/forwarding.js';
import { ApiClientError } from '../lib/api-client.js';
import { errorEnvelope } from '../lib/error-envelope.js';

declare module 'hono' {
    interface ContextVariableMap {
        /**
         * The uid behind `userBearer`, as resolved by the BFF. Only set by
         * `requireVerifiedUser()` — a route that merely ran `requireUserBearer()`
         * has NOT had its caller authenticated.
         */
        viewerUid: string;
        /**
         * The viewer's account tier, resolved by the BFF on the same round trip
         * as `viewerUid`. Set only by `requireVerifiedUser()`; read by
         * `requireCreatorPro()`. Never taken from the request.
         */
        viewerTier: 'free' | 'creator_pro';
    }
}

/**
 * Turn the *presence* check of `requireUserBearer()` into an actual
 * authentication check, by asking the BFF who the bearer belongs to.
 *
 * Telephony cannot verify a session token itself — it holds no verification
 * key — which is why `requireUserBearer` documents itself as a presence check
 * only. That is safe for routes that go on to *use* the bearer
 * against the BFF, because the BFF rejects a bad one and the route fails with
 * it. It is NOT safe for a route that never calls the BFF: there, nothing
 * downstream ever looks at the token, and `Authorization: Bearer anything` is
 * as good as a real session. `/users/me/phone-lookup` was exactly that — an
 * open, per-call-billed Twilio Lookup proxy on the public internet.
 *
 * Use this on any route that (a) never forwards the bearer to the BFF, or
 * (b) needs a uid it can trust for a system-auth write.
 *
 * Costs one round-trip to `GET /api/v1/users/me`. Mount it AFTER
 * `requireUserBearer()`, which supplies `userBearer`.
 */
export const requireVerifiedUser = (): MiddlewareHandler => {
    return async (c, next) => {
        const bearer = c.get('userBearer') as string | undefined;
        if (!bearer) {
            // Programmer error: requireUserBearer() didn't run first.
            return c.json(errorEnvelope(c, 'Authentication required'), 401);
        }

        let viewer: Awaited<ReturnType<typeof resolveViewer>>;
        try {
            viewer = await resolveViewer(bearer);
        } catch (err) {
            if (err instanceof ApiClientError && err.status === 401) {
                return c.json(errorEnvelope(c, 'Authentication required', { code: 'unauthenticated' }), 401);
            }
            if (err instanceof ApiClientError && err.status === 403) {
                return c.json(errorEnvelope(c, 'Access denied', { code: 'forbidden' }), 403);
            }
            throw err;
        }

        if (!viewer) {
            // Valid token, no profile yet — signed in but not onboarded.
            return c.json(errorEnvelope(c, 'Finish setting up your account first', { code: 'forbidden' }), 403);
        }

        c.set('viewerUid', viewer.uid);
        c.set('viewerTier', viewer.tier);
        return next();
    };
};

/**
 * Gate a route on the viewer's paid tier (`creator_pro`).
 *
 * Every route this guards spends real money on the caller's behalf: a dedicated
 * number is a recurring Twilio purchase (~$1.15/mo), and every PSTN leg — shared
 * number included — bills per minute. Those are direct, recurring costs with no
 * free-tier story behind them, which is what distinguishes this gate from a
 * willingness-to-pay lever. See `docs/features/telephony-call-forwarding.md`.
 *
 * Mount AFTER `requireVerifiedUser()`, which supplies `viewerTier` from the
 * BFF's view of the bearer. Reading the tier from the request body would defeat
 * the point — the caller would simply send `creator_pro`.
 *
 * Fails closed: a profile with no `tier` normalises to `'free'` in
 * `resolveViewer`, so an unparseable or legacy user doc is refused rather than
 * waved through.
 *
 * Takes the `feature` it guards so the 403 says WHICH gate tripped
 * (`TierRequiredError` in `shared/types/features`). Without that a client can
 * only render one generic upsell for every gate in the product; with it,
 * apps/web and apps/mobile can branch on the id and show the right copy.
 *
 * **The BFF will need a twin of this.** The remaining gates in the catalog
 * (`enrichment.ai-metadata`, `audio.voice-isolation`) enforce in
 * `apps/vox-pop-api`, which has its own `errorEnvelope` and no equivalent
 * middleware yet. When it lands, it must emit the same `TierRequiredError`
 * shape from the same shared schema — two gates that answer differently are
 * worse than one gate.
 */
export const requireCreatorPro = (feature: FeatureId): MiddlewareHandler => {
    return async (c, next) => {
        const tier = c.get('viewerTier') as 'free' | 'creator_pro' | undefined;
        if (tier === undefined) {
            // Programmer error: requireVerifiedUser() didn't run first. Refuse
            // rather than assume — this guard is the thing standing between an
            // anonymous POST and a Twilio invoice.
            return c.json(errorEnvelope(c, 'Authentication required'), 401);
        }
        if (tier !== 'creator_pro') {
            return c.json(
                errorEnvelope(
                    c,
                    'Phone forwarding is a Creator Pro feature. Upgrade to route calls into your Vox Pop inbox.',
                    { code: TIER_REQUIRED, feature, requiredTier: 'creator_pro' },
                ),
                403,
            );
        }
        return next();
    };
};
