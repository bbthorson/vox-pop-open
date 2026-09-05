import { createRoute } from '@hono/zod-openapi';
import { errorResponse } from './openapi-envelopes.js';
import { effectsOf } from './route-effects.js';
import { SESSION_AUDIENCES } from '@vox-pop/shared';

/** Every audience name, for deciding whether a route is actually restricted. */
const ALL_AUDIENCE_NAMES = Object.keys(SESSION_AUDIENCES);

/**
 * `createRoute`, plus the error responses a route's middleware can produce.
 *
 * ── The problem this solves ─────────────────────────────────────────
 * `@hono/zod-openapi` type-checks a handler's return value against the route's
 * declared `responses`, which makes payload drift essentially impossible. But
 * it only sees the handler. A 401 from `requireAuth`, a 429 from `rateLimit`,
 * or a 500 from the app-level `onError` short-circuits BEFORE the handler runs,
 * so the compiler can't know those are reachable — and won't complain when a
 * route omits them.
 *
 * The 2026-07-28 drift audit found exactly that, systematically: all 49
 * annotated operations sit behind `rateLimit()`, and 2 declared a 429. 46 of 49
 * could 500 via `onError` and didn't say so. The payload half of the contract
 * was spotless; the failure half was mostly fiction.
 *
 * ── How it works ────────────────────────────────────────────────────
 * Middleware tags itself (`lib/route-effects.ts`), and this reads the tags off
 * the route's own `middleware` array:
 *
 *   - `requireAuth()`  → 401, plus 403 when it accepts only some audiences
 *   - `rateLimit(...)` → 429, with the preset's actual limit in the description
 *   - always           → 500 (any handler can throw into `onError`)
 *   - `optionalAuth()` → nothing; it never 401s on its own
 *
 * Explicit entries always win, so a route that documents a more specific reason
 * for one of these codes keeps its own wording.
 *
 * Use this instead of `createRoute` for every app-facing route. The point is
 * that the NEXT route added is correct without anyone remembering to be.
 */

/** Derive the middleware-produced error responses for a route config. */
function derivedResponses(middleware: unknown): Record<number, ReturnType<typeof errorResponse>> {
    const effects = effectsOf(middleware);
    const out: Record<number, ReturnType<typeof errorResponse>> = {};

    const auth = effects.find((e) => e.kind === 'auth-required');
    if (auth && auth.kind === 'auth-required') {
        out[401] = errorResponse('Missing, invalid, or expired credentials');
        // A route reachable by only some session tiers can 403 a valid
        // credential minted for another. Naming the accepted tiers matters more
        // than the code: a client that gets 403 here needs to know it holds the
        // wrong KIND of session, which is not something re-authenticating as
        // the same tier fixes. Only emitted when the route is actually
        // restricted — a route open to every audience cannot produce it.
        if (auth.audiences.length < ALL_AUDIENCE_NAMES.length) {
            out[403] = errorResponse(
                `Session audience not permitted (requires ${auth.audiences.join(' or ')})`,
            );
        }
    }

    const rl = effects.find((e) => e.kind === 'rate-limited');
    if (rl && rl.kind === 'rate-limited') {
        // Spell out the actual budget — "429" alone doesn't tell a client
        // whether it's 10/15min or 60/min, and those imply different backoffs.
        const window =
            rl.windowMs !== undefined
                ? rl.windowMs % 60_000 === 0
                    ? `${rl.windowMs / 60_000} min`
                    : `${Math.round(rl.windowMs / 1000)}s`
                : undefined;
        const budget = rl.limit !== undefined && window ? ` (${rl.limit} per ${window})` : '';
        out[429] = errorResponse(`Rate limit exceeded${budget}`);
    }

    // Unconditional: `onError` (middleware/error-handler.ts) turns any thrown
    // error into a 500 envelope, on every route without exception.
    out[500] = errorResponse('Unexpected server error');

    return out;
}

/**
 * Typed passthrough to `createRoute` with the derived responses merged in.
 *
 * The generic keeps the caller's literal config type flowing through, so
 * `app.openapi(route, handler)` still type-checks the handler exactly as it
 * did with a bare `createRoute`.
 */
export function createAppRoute<R extends Parameters<typeof createRoute>[0]>(config: R) {
    return createRoute({
        ...config,
        responses: {
            ...derivedResponses((config as { middleware?: unknown }).middleware),
            ...config.responses,
        },
    } as R);
}
