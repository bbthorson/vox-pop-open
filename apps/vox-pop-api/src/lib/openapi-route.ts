import { createRoute } from '@hono/zod-openapi';
import { errorResponse } from './openapi-envelopes.js';
import { effectsOf, type RouteEffect } from './route-effects.js';
import { ERROR_CODES, isErrorCode, type ErrorCode } from './error-codes.js';
import { SESSION_AUDIENCES, type SessionAudience } from '@vox-pop/shared';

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
 * ── Audiences and security, from the same tag ───────────────────────
 * The auth tag also decides two things a caller reads, so they cannot be
 * hand-written wrong (see `specs/drafts/public-api-spec.md`, step 1):
 *
 *   - `x-voxpop-audiences` on every operation: the session tiers the route's
 *     auth middleware accepts, or `['anonymous']` for a route with none. The
 *     public spec (`lib/public-openapi.ts`) filters on this array, which is the
 *     same one `requireAuth` enforces — so the docs cannot drift from access.
 *   - `security`: `requireAuth()` → bearer; `optionalAuth()` → bearer OR
 *     nothing (`[{}, { bearerAuth: [] }]`); no auth middleware → `[]`.
 *
 * A route with no auth middleware must SAY it is anonymous with `security: []`,
 * and a route with auth middleware must not write `security` at all. Either
 * mistake throws at module load, so "absence of `requireAuth()`" can no longer
 * quietly mean "public" — the forgotten-middleware case fails the build.
 *
 * `x-voxpop-public: true` is the one hand-written opt-in, and only a route that
 * admits anonymous callers may carry it: an anonymous route (the key exchange,
 * the download link target, the embed's profile read and pending upload) or an
 * `optionalAuth()` route (the embed's prompt read), whose anonymous branch is
 * then what gets published. A `requireAuth()` route gets in only by accepting
 * the `api` audience. The flag is documentation only: it is never read at
 * runtime, so publishing a route cannot change who may call it.
 *
 * ── Error codes ─────────────────────────────────────────────────────
 * A route may declare `x-voxpop-error-codes`: the `error.code` values its
 * HANDLER returns, each from the registry in `lib/error-codes.ts`. The codes
 * the middleware returns (`unauthenticated`, `audience_not_permitted`,
 * `account_disabled`, `rate_limited`, `internal_error`) are merged in from the
 * same tags as the responses above, so a declaration cannot forget them. Every
 * code must belong to a status the operation documents. Public operations must
 * declare the list (`openapi-contract.test.ts`); the public document types
 * `error.code` from it (`lib/public-openapi.ts`).
 *
 * `x-voxpop-public-description` is the partner-facing text for a public
 * operation, swapped in for `description` by the public filter, so the
 * internal one can keep naming internals for `/docs`.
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

    const tier = effects.find((e) => e.kind === 'tier-required');
    if (tier && tier.kind === 'tier-required') {
        const tierMsg = `Requires ${tier.tier} tier (code: TIER_REQUIRED, feature: ${tier.feature})`;
        if (out[403]) {
            out[403] = errorResponse(`${out[403].description}; or ${tierMsg}`);
        } else {
            out[403] = errorResponse(tierMsg);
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

/** The error codes the route's middleware can return; mirrors `derivedResponses`. */
function derivedErrorCodes(middleware: unknown): ErrorCode[] {
    const effects = effectsOf(middleware);
    const out: ErrorCode[] = [];
    const auth = effects.find((e) => e.kind === 'auth-required');
    if (auth && auth.kind === 'auth-required') {
        out.push('unauthenticated');
        if (auth.audiences.length < ALL_AUDIENCE_NAMES.length) out.push('audience_not_permitted');
        // `requireAuth` re-checks the account block (disabled or deactivated) for responder sessions.
        if (auth.audiences.includes('responder')) {
            out.push('account_disabled', 'account_deactivated');
        }
    }
    if (effects.some((e) => e.kind === 'rate-limited')) out.push('rate_limited');
    out.push('internal_error');
    return out;
}

/**
 * Validate a route's declared `x-voxpop-error-codes` and merge in the
 * middleware's, in registry order. `undefined` when the route declares none.
 */
function resolvedErrorCodes(
    declared: unknown,
    middleware: unknown,
    statuses: number[],
    label: string,
): ErrorCode[] | undefined {
    if (declared === undefined) return undefined;
    if (!Array.isArray(declared)) throw new Error(`${label}: x-voxpop-error-codes must be an array`);
    for (const code of declared) {
        if (!isErrorCode(code)) {
            throw new Error(`${label}: error code ${JSON.stringify(code)} is not in the registry (lib/error-codes.ts)`);
        }
        if (!ERROR_CODES[code].statuses.some((s) => statuses.includes(s))) {
            throw new Error(
                `${label}: error code ${code} is returned with ${ERROR_CODES[code].statuses.join('/')}, which the route does not document`,
            );
        }
    }
    const all = new Set<ErrorCode>([...(declared as ErrorCode[]), ...derivedErrorCodes(middleware)]);
    return (Object.keys(ERROR_CODES) as ErrorCode[]).filter((c) => all.has(c));
}

/** Audience value for a route with no auth middleware. Not a session tier. */
const ANONYMOUS_AUDIENCE = 'anonymous';

type RouteAudience = SessionAudience | typeof ANONYMOUS_AUDIENCE;

/** The bearer requirement, as every authenticated operation states it. */
const BEARER: Record<string, string[]> = { bearerAuth: [] };

type AuthEffect = Extract<RouteEffect, { kind: 'auth-required' | 'auth-optional' }>;

/**
 * Derive `x-voxpop-audiences` and `security` from the route's auth tag, or
 * throw when the route's declaration contradicts it. `label` names the route
 * in the error, since this runs at module load with no stack worth reading.
 */
function derivedAccess(
    config: { middleware?: unknown; security?: unknown; [key: string]: unknown },
    label: string,
): { audiences: RouteAudience[]; security: Record<string, string[]>[] } {
    const auth = effectsOf(config.middleware).find(
        (e): e is AuthEffect => e.kind === 'auth-required' || e.kind === 'auth-optional',
    );

    if ('x-voxpop-audiences' in config) {
        throw new Error(`${label}: x-voxpop-audiences is derived from the auth middleware; do not set it`);
    }

    if (auth) {
        if (config.security !== undefined) {
            throw new Error(
                `${label}: security is derived from ${auth.kind === 'auth-required' ? 'requireAuth()' : 'optionalAuth()'}; remove the explicit value`,
            );
        }
        // `optionalAuth()` admits anonymous callers, so its anonymous branch can
        // be published by the same opt-in as a fully anonymous route. A route
        // that REQUIRES a credential gets in only by accepting `api`.
        if (auth.kind === 'auth-required' && config['x-voxpop-public'] !== undefined) {
            throw new Error(
                `${label}: x-voxpop-public is only for routes that admit anonymous callers; a requireAuth() route is public iff it accepts the 'api' audience`,
            );
        }
        if (config['x-voxpop-public'] !== undefined && config['x-voxpop-public'] !== true) {
            throw new Error(`${label}: x-voxpop-public must be \`true\` or absent`);
        }
        return {
            audiences: [...auth.audiences],
            // `{}` first: an empty requirement means "no credential", so the
            // pair reads "anonymous, or a bearer" — which is exactly optionalAuth.
            security: auth.kind === 'auth-required' ? [BEARER] : [{}, BEARER],
        };
    }

    if (!Array.isArray(config.security) || config.security.length !== 0) {
        throw new Error(
            `${label}: no requireAuth()/optionalAuth() in middleware. Add one, or declare the route anonymous with \`security: []\``,
        );
    }
    if (config['x-voxpop-public'] !== undefined && config['x-voxpop-public'] !== true) {
        throw new Error(`${label}: x-voxpop-public must be \`true\` or absent`);
    }
    return { audiences: [ANONYMOUS_AUDIENCE], security: [] };
}

/**
 * Typed passthrough to `createRoute` with the derived responses, audiences and
 * security merged in.
 *
 * The generic keeps the caller's literal config type flowing through, so
 * `app.openapi(route, handler)` still type-checks the handler exactly as it
 * did with a bare `createRoute`.
 */
export function createAppRoute<R extends Parameters<typeof createRoute>[0]>(config: R) {
    const label = `${config.method.toUpperCase()} ${config.path} (${config.operationId ?? 'no operationId'})`;
    const { audiences, security } = derivedAccess(config as unknown as Parameters<typeof derivedAccess>[0], label);
    const middleware = (config as { middleware?: unknown }).middleware;
    const responses = { ...derivedResponses(middleware), ...config.responses };
    const errorCodes = resolvedErrorCodes(
        (config as Record<string, unknown>)['x-voxpop-error-codes'],
        middleware,
        Object.keys(responses).map(Number),
        label,
    );
    return createRoute({
        ...config,
        security,
        // Passed through verbatim by zod-to-openapi's `generatePath`, which
        // spreads every unrecognised route key onto the operation object.
        // `openapi-contract.test.ts` asserts it survives, so a library upgrade
        // that starts dropping `x-` keys fails there rather than emptying the
        // public spec silently.
        'x-voxpop-audiences': audiences,
        ...(errorCodes ? { 'x-voxpop-error-codes': errorCodes } : {}),
        responses,
    } as R);
}
