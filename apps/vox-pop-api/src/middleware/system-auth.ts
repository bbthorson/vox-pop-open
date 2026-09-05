import type { MiddlewareHandler } from 'hono';
import { timingSafeEqual } from 'node:crypto';
import { logger } from '../lib/logger.js';
import { errorEnvelope } from '../lib/error-envelope.js';

/**
 * System-auth middleware — verifies that the request comes from a trusted
 * sibling deployable rather than an end user, **and that this particular
 * deployable is one of the ones that route is for**.
 *
 * Mechanism: shared-secret bearer auth. The caller sends
 * `Authorization: Bearer <secret>`; the secret identifies *which* caller it is,
 * and the route says which callers it accepts. On mismatch or on a caller not
 * named by the route: 401.
 *
 * ## Why the caller has an identity now
 *
 * It used to be one flat `SYSTEM_AUTH_TOKEN`, held by four Workers, opening
 * every `/api/v1/system/*` route to all of them. That is a much larger
 * capability than any of them needs:
 *
 *   - **apps/public** needs exactly one route, `system/rate-limit/check`, and
 *     held a secret that also mints creator sessions (`system/auth/session`),
 *     grants paid tiers (`system/users/:uid/tier`) and writes AT Protocol OAuth
 *     state. It is the surface an anonymous responder talks to.
 *   - **apps/telephony** answers unauthenticated Twilio webhooks and held the
 *     same secret. A compromise there was a compromise of identity.
 *
 * So the blast radius of any one of these leaking was "everything", and the
 * cheapest fix — narrow *what a given secret can do* — needed the server to
 * know who was calling. `SYSTEM_CALLERS` below is that knowledge.
 *
 * ## Two independent halves, deployable separately
 *
 * **The route allowlist** (`requireSystemAuth({ callers })`) lands with this
 * code and needs no new secrets: `callers` is required at every call site, so a
 * route cannot be added without someone deciding who may call it, and the
 * decision is checked rather than documented.
 *
 * **The per-caller secrets** are an ops rollout that needs no code change.
 * Each caller resolves `SYSTEM_AUTH_TOKEN_<CALLER>` and **falls back to the
 * legacy `SYSTEM_AUTH_TOKEN`** when that is unset. With only the legacy secret
 * provisioned every caller's secret is the same value, so the allowlist is
 * enforced from the first deploy and nothing has to be rotated in lockstep —
 * which matters, because rotating one secret across four Workers simultaneously
 * is the kind of change that takes the whole system down between two deploys.
 * Provisioning `SYSTEM_AUTH_TOKEN_PUBLIC` and pointing apps/public at it then
 * collapses that caller's reach to its one route, with no BFF deploy at all.
 * `docs/system-api.md` § Per-caller secrets has the sequence.
 *
 * Rotation of one caller's secret is likewise independent: set the new value,
 * deploy that Worker, done.
 *
 * ## Identification is by value, and ambiguity is resolved permissively
 *
 * The presented token is compared against every configured caller secret; the
 * matches identify the caller. During the fallback state above, *every* caller
 * matches — which is correct: the shared secret genuinely does belong to all of
 * them, and the request is allowed if any matching caller is on the route's
 * list. As distinct secrets land, each token narrows to one caller on its own.
 *
 * ## Why not GCP-issued ID tokens
 *
 * Same answer as before the split: these are Cloudflare Workers, and a shared
 * secret is the simplest mechanism that works. This middleware stays the swap
 * point — an mTLS or signed-JWT scheme would replace `identifyCallers` and
 * leave every route's `callers` list untouched, which is the part that encodes
 * the actual policy.
 *
 * Constant-time comparison defends against timing side-channels on the secret.
 * Uses Node's C++-backed `crypto.timingSafeEqual` — a hand-rolled JS loop is
 * unreliable here because V8's JIT can eliminate the length-flat pass (dead-code
 * elimination) and the two branches don't run identical per-iteration ops, both
 * of which reintroduce timing/length leaks.
 */

/**
 * The deployables allowed to make system-auth calls, and the env var holding
 * each one's secret.
 *
 * Adding a member here is adding a *principal*, not a convenience. The routes
 * it may reach are named at each route, not here, so this list stays a list of
 * who exists rather than a second place policy hides.
 */
export const SYSTEM_CALLERS = {
    /**
     * `apps/web` — the dashboard Worker (`vox-pop-inbox`). The broadest caller
     * by far: it is the only one that mints sessions, and it drives the whole
     * AT Protocol OAuth ceremony on the user's behalf.
     */
    web: 'SYSTEM_AUTH_TOKEN_WEB',
    /**
     * `apps/public` — the anonymous capture + marketing surface. Reaches
     * `system/rate-limit/check` and nothing else, which is the entire reason
     * this split exists.
     */
    public: 'SYSTEM_AUTH_TOKEN_PUBLIC',
    /**
     * `apps/telephony` — the SIP/Twilio channel adapter. Resolves inbound
     * numbers to uids and writes captured voicemail. Must never reach
     * `system/auth/*` (it would be minting sessions off an unauthenticated
     * webhook), `system/users/:uid/tier` (a paid-tier grant), or the
     * `system/atproto*` cluster (OAuth state and handoff codes).
     */
    telephony: 'SYSTEM_AUTH_TOKEN_TELEPHONY',
    /**
     * Operator tooling and schedulers — `scripts/grant-tier.mjs`, and whatever
     * drives the TTL and enrichment sweeps from outside the Worker. Not a
     * deployable; a human or a cron with a secret. Kept distinct so that a
     * Worker secret leaking never carries the grant-a-tier capability.
     */
    ops: 'SYSTEM_AUTH_TOKEN_OPS',
} as const;

export type SystemCaller = keyof typeof SYSTEM_CALLERS;

/** The legacy single secret. Every caller falls back to it — see the header. */
const LEGACY_ENV = 'SYSTEM_AUTH_TOKEN';

declare module 'hono' {
    interface ContextVariableMap {
        /**
         * The callers whose secret matched the presented token, set by
         * {@link requireSystemAuth}.
         *
         * More than one during the shared-secret fallback, which is why it is a
         * list rather than a single id — a handler that logs "who called me"
         * should say `web|public|telephony|ops` in that state rather than pick
         * one and be wrong.
         */
        systemCallers: SystemCaller[];
    }
}

/**
 * Constant-time string comparison. Compares the UTF-8 byte buffers via
 * `timingSafeEqual`; a length mismatch short-circuits to `false` (the
 * secret's length is a fixed deployment property, not attacker-varying
 * per-request data, so the early return leaks nothing useful).
 */
function constantTimeEqual(a: string, b: string): boolean {
    const bufA = Buffer.from(a, 'utf8');
    const bufB = Buffer.from(b, 'utf8');
    if (bufA.length !== bufB.length) return false;
    return timingSafeEqual(bufA, bufB);
}

function extractBearer(authHeader: string | undefined): string | null {
    if (!authHeader) return null;
    const prefix = 'Bearer ';
    if (!authHeader.startsWith(prefix)) return null;
    const token = authHeader.slice(prefix.length).trim();
    return token || null;
}

/**
 * Minimum acceptable length for a system-auth secret.
 *
 * A 32-character secret provides ~192 bits of entropy for a random
 * hex/alphanumeric value and matches NIST SP 800-132 guidance for
 * shared secrets used in bearer-token authentication. Shorter secrets
 * are ignored rather than accepted, which fails closed: a caller whose
 * secret is too short authenticates as nobody.
 */
const SYSTEM_AUTH_TOKEN_MIN_LENGTH = 32;

/**
 * Read one caller's secret, or `null` if it is unset, blank, or too short.
 *
 * Trimmed at the source so the emptiness/length guards and the constant-time
 * comparison all operate on the same value. A secret stored with trailing
 * whitespace (e.g. base64 piped into `gcloud secrets versions add
 * --data-file=-`, which appends a newline) otherwise passes every guard and
 * then matches nothing — a silent, total system-auth outage (hit during the
 * 2026-07-20 rotation). The caller-supplied token is trimmed by `extractBearer`.
 */
function readSecret(envVar: string): string | null {
    const raw = process.env[envVar]?.trim();
    if (!raw) return null;
    if (raw.length < SYSTEM_AUTH_TOKEN_MIN_LENGTH) {
        logger.error(
            { envVar, minLength: SYSTEM_AUTH_TOKEN_MIN_LENGTH, actualLength: raw.length },
            '[system-auth] secret is too short; ignoring it (rotate to ≥32 chars)',
        );
        return null;
    }
    return raw;
}

/**
 * Every caller that has a usable secret configured, with the secret.
 *
 * Read per request rather than memoized: the env is process-wide and a test
 * that swaps `SYSTEM_AUTH_TOKEN` between cases must see the swap. The cost is
 * four env reads and up to four `timingSafeEqual` calls on a system-to-system
 * path, which is nothing next to the Postgres round trip every one of these
 * routes then makes.
 */
function configuredSecrets(): { caller: SystemCaller; secret: string }[] {
    const legacy = readSecret(LEGACY_ENV);
    const entries: { caller: SystemCaller; secret: string }[] = [];

    for (const [caller, envVar] of Object.entries(SYSTEM_CALLERS) as [SystemCaller, string][]) {
        const secret = readSecret(envVar) ?? legacy;
        if (secret) entries.push({ caller, secret });
    }

    return entries;
}

/** Which callers does this token authenticate as? Usually one; see the header. */
function identifyCallers(presented: string): SystemCaller[] {
    return configuredSecrets()
        .filter(({ secret }) => constantTimeEqual(presented, secret))
        .map(({ caller }) => caller);
}

export interface SystemAuthOptions {
    /**
     * Which deployables may call this route.
     *
     * **Required, with no default.** A default would be a policy decision made
     * once and inherited silently by every route added afterwards — which is
     * exactly how the flat token got its reach. Naming the callers is a
     * sentence a reviewer can check against the route's actual purpose.
     */
    callers: readonly SystemCaller[];
}

/**
 * System-auth middleware. Verifies the bearer against the configured caller
 * secrets and checks the identified caller against this route's allowlist.
 *
 * 401 on a missing bearer, an unrecognised one, or a recognised one whose
 * caller is not on the list — the three are indistinguishable to the caller on
 * purpose, so a leaked telephony secret cannot be used to map which routes it
 * *would* have reached. 503 when no secret is configured at all (fail-closed;
 * a misconfigured deploy refuses rather than silently opening).
 */
export const requireSystemAuth = (options: SystemAuthOptions): MiddlewareHandler => {
    const allowed = new Set(options.callers);

    return async (c, next) => {
        const requestId = c.get('requestId');
        const configured = configuredSecrets();

        if (configured.length === 0) {
            // Fail-closed — refusing the request is better than silently
            // letting it through. The deployment is misconfigured.
            logger.error(
                { requestId, legacyEnv: LEGACY_ENV },
                '[system-auth] no system-auth secret is configured; refusing',
            );
            return c.json(errorEnvelope(c, 'System auth not configured'), 503);
        }

        const presented = extractBearer(c.req.header('authorization'));
        if (!presented) {
            return c.json(errorEnvelope(c, 'System authentication required'), 401);
        }

        const callers = identifyCallers(presented);
        if (callers.length === 0) {
            logger.warn(
                { requestId, method: c.req.method, url: c.req.path },
                '[system-auth] token matches no configured caller',
            );
            return c.json(errorEnvelope(c, 'Invalid system credentials'), 401);
        }

        const permitted = callers.filter((caller) => allowed.has(caller));
        if (permitted.length === 0) {
            // At warn and with both lists: this is the interesting event. Either
            // a caller is reaching for a route it was never meant to touch, or
            // its secret has been taken and is being tried elsewhere.
            logger.warn(
                {
                    requestId,
                    method: c.req.method,
                    url: c.req.path,
                    caller: callers.join('|'),
                    allowed: [...allowed].join('|'),
                },
                '[system-auth] caller is not permitted on this route',
            );
            return c.json(errorEnvelope(c, 'Invalid system credentials'), 401);
        }

        c.set('systemCallers', permitted);
        return next();
    };
};
