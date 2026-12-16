import type { MiddlewareHandler } from 'hono';
import type { SessionAudience } from '@vox-pop/shared';

/**
 * Middleware self-description, so OpenAPI route declarations can derive the
 * error responses their middleware can produce.
 *
 * ── Why this exists ─────────────────────────────────────────────────
 * `@hono/zod-openapi` type-checks a handler's return against the route's
 * declared `responses`. That catches payload drift completely — but it only
 * sees the HANDLER. Responses produced by *middleware* (a 401 from
 * `requireAuth`, a 429 from `rateLimit`) never reach the handler at all, so
 * the compiler cannot know they're reachable and cannot notice when a route
 * fails to declare them.
 *
 * The 2026-07-28 drift audit measured the result: every one of the 49
 * annotated operations sits behind `rateLimit()`, and exactly 2 declared a
 * 429. Same story for 500, which `onError` can produce on any route.
 *
 * Rather than hand-write ~93 response entries — which would be correct once
 * and then rot the moment someone adds a route — middleware tags itself here,
 * and `createAppRoute` (see `./openapi-route.ts`) reads the tags off the
 * route's own `middleware` array. New routes are then correct by default.
 */

/** Non-enumerable marker key, so a tag never shows up in logs or serialization. */
const ROUTE_EFFECT = Symbol.for('voxpop.routeEffect');

export type RouteEffect =
    /**
     * Rejects unauthenticated callers with 401, and callers whose credential
     * was minted for an audience outside `audiences` with 403.
     *
     * `audiences` is always populated — `requireAuth()` defaults it to
     * `['creator']` — so a route that lists fewer than every audience is the
     * normal case, not the exception. See `middleware/auth.ts`.
     */
    | { kind: 'auth-required'; audiences: readonly SessionAudience[] }
    /**
     * Accepts anonymous callers; never 401s on its own. `audiences` are the
     * session tiers whose bearer is honoured — any other tier is treated as
     * anonymous rather than refused. Carried so a route's audience set is
     * knowable for every auth-bearing route, not only the required ones.
     */
    | { kind: 'auth-optional'; audiences: readonly SessionAudience[] }
    /** Can reject with 429 once the caller exceeds `limit` per `windowMs`. */
    | { kind: 'rate-limited'; limit?: number; windowMs?: number }
    /** Can reject with 403 TIER_REQUIRED when the caller lacks the required tier. */
    | { kind: 'tier-required'; tier: string; feature: string };

type Tagged = MiddlewareHandler & { [ROUTE_EFFECT]?: RouteEffect };

/**
 * Attach an effect tag to a middleware instance. Called by the middleware
 * factories themselves; nothing else should need it.
 */
export function tagEffect(handler: MiddlewareHandler, effect: RouteEffect): MiddlewareHandler {
    Object.defineProperty(handler, ROUTE_EFFECT, {
        value: effect,
        enumerable: false,
        writable: false,
    });
    return handler;
}

/**
 * Read the effects off a route's `middleware` array. Untagged middleware is
 * ignored, so this is safe to call on any route regardless of what it mounts.
 */
export function effectsOf(middleware: unknown): RouteEffect[] {
    if (!middleware) return [];
    const list = Array.isArray(middleware) ? middleware : [middleware];
    return list
        .map((m) => (m as Tagged | undefined)?.[ROUTE_EFFECT])
        .filter((e): e is RouteEffect => e !== undefined);
}
