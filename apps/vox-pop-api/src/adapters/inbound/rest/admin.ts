import { Hono } from 'hono';
import type { Context, MiddlewareHandler } from 'hono';
import { AdminIdentitySchema, AdminOverviewSchema } from 'shared/api-codecs';
import { requireAuth } from '../../../middleware/auth.js';
import { requireAdmin } from '../../../middleware/admin-auth.js';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { buildAdminOverview } from '../../../lib/admin-overview.js';
import { loadUserProfile } from '../../../lib/ports/bindings.js';
import { logger } from '../../../lib/logger.js';

/**
 * `/api/v1/admin/*` — the internal operator console's API surface
 * (`specs/admin-dashboard.md` § 5).
 *
 * ## Plain `Hono`, not `OpenAPIHono`, and that is the mechanism
 *
 * The admin surface is excluded from the published OpenAPI document — it is
 * internal and carries no stability guarantee, the same posture `/system/*`
 * takes. `OPENAPI_INFO` is default-secure (every documented operation requires
 * a bearer unless it opts out), so the exclusion is achieved by **construction**
 * rather than by a filter someone has to remember: a plain router contributes no
 * definitions to `a.doc31()` at all. Annotating these routes and then filtering
 * them back out would be one refactor away from publishing the console's map.
 *
 * ## Middleware order, which is deliberate
 *
 * `requireAuth()` → `requireAdmin()` → `rateLimit(...)`, on every route.
 *
 * The gate runs **before** the limiter, which is the reverse of the rest of this
 * service. Two reasons, both concrete. A prober hitting `/admin/*` should cost
 * us nothing — session verification is offline, so a rejection this way does no
 * I/O at all, while a limiter-first order would put a Firestore write in front
 * of every unauthenticated probe. And the `sensitive` bucket is 5 per hour: if
 * an anonymous caller could spend it, they could lock the one operator out of
 * the disable button by hitting the URL six times.
 *
 * ## What is wired versus what answers
 *
 * P0 (`specs/admin-dashboard.md` § 13) ships the auth boundary and one screen.
 * `GET /me` and `GET /overview` are live; every other route in § 5 is mounted
 * with its full middleware stack and answers **501**. That is not a placeholder
 * for its own sake — it means the security boundary exists and is tested for
 * routes whose bodies land in P1–P3, so a later phase adds a handler rather than
 * a handler *and* a gate it might get wrong. `admin.test.ts` asserts the matrix
 * over every route in `ADMIN_ROUTES` below, so a route added without one fails
 * the suite.
 *
 * **Every mutation here needs an audit entry before it returns** (§ 7) — that is
 * P1's first task, landing *with* the first working mutation and never after it.
 * The stubs below write nothing because they do nothing.
 */

const app = new Hono();

/**
 * The admin middleware stack, as one value.
 *
 * Composed here rather than repeated per route so that "is the gate on this
 * route?" is not a question anyone has to answer by reading. A route that
 * forgets `requireAdmin()` is an open admin endpoint, and the only reliable
 * defense against that is making it impossible to write the route without it.
 */
function adminRoute(
    limit: (typeof RATE_LIMITS)[keyof typeof RATE_LIMITS],
): [MiddlewareHandler, MiddlewareHandler, MiddlewareHandler] {
    // A fixed-length tuple, not `MiddlewareHandler[]`. Hono's `.get()/.post()`
    // overloads are arity-typed, and spreading a plain array collapses them —
    // TypeScript then reads the path argument as a handler and rejects the call.
    // Both audiences pass `requireAuth` here, and that is deliberate — it does
    // NOT make this surface responder-reachable. `requireAdmin()` gates on the
    // DID allowlist and answers 404, uniformly, to everyone who is not on it; a
    // responder has no `did` claim at all, so it is refused one line later.
    //
    // The reason to refuse it THERE rather than here is § 3.5: a prober must
    // not learn the surface exists. `requireAuth`'s audience check answers 403,
    // which distinguishes "this path is real but not for your tier" from the
    // 404 a nonexistent path gets — handing back exactly the map the 404 exists
    // to withhold. The route-matrix test asserts the 404 for a responder.
    return [requireAuth({ audiences: ['creator', 'responder'] }), requireAdmin(), rateLimit(limit)];
}

/**
 * Every route on this surface, as data.
 *
 * `admin.test.ts` iterates this to assert the auth matrix — {no token, session
 * with a uid but no `did` claim, session whose DID is not allowlisted, session
 * with an allowlisted DID} → {401, 404, 404, not-404} — over all of them. Adding
 * a route without adding it here does not silently escape the test: the test
 * cross-checks this list against the router's registered routes and fails on a
 * mismatch in either direction.
 */
export const ADMIN_ROUTES = [
    { method: 'GET', path: '/me' },
    { method: 'GET', path: '/overview' },
    { method: 'GET', path: '/users' },
    { method: 'GET', path: '/users/:uid' },
    { method: 'POST', path: '/users/:uid/disable' },
    { method: 'POST', path: '/users/:uid/reveal' },
    { method: 'GET', path: '/content' },
    { method: 'POST', path: '/content/:postId/visibility' },
    { method: 'POST', path: '/ops/enrichment-sweep' },
    { method: 'POST', path: '/ops/replies/:postId/reenrich' },
    { method: 'GET', path: '/audit' },
] as const;

/**
 * The answer for a route that is gated but not yet built.
 *
 * 501 rather than 404: past `requireAdmin()` the caller *is* an admin, and
 * hiding the surface from them buys nothing while making an unbuilt phase look
 * like a broken deploy. The 404 that matters is the one the gate returns to
 * everyone else.
 */
function notImplemented(c: Context, phase: string) {
    return c.json(
        errorEnvelope(c, `Not implemented yet — ${phase}`, { code: 'NOT_IMPLEMENTED' }),
        501,
    );
}

// ---------------------------------------------------------------------------
// Live in P0
// ---------------------------------------------------------------------------

/**
 * `GET /api/v1/admin/me` — the console's gate and its banner, in one call.
 *
 * The `(admin)` layout calls this to decide whether to render at all, and reads
 * the handle out of it for the persistent `ADMIN — <handle>` strip. Reaching
 * this handler at all means the DID is allowlisted, so the response is a
 * projection and not a decision.
 */
app.get('/me', ...adminRoute(RATE_LIMITS.read), async (c) => {
    const did = c.get('adminDid');
    const uid = c.get('viewerUid');

    // `viewerUid` is non-null past `requireAuth()`. The guard is for the type,
    // and costs nothing.
    if (!uid) return c.json(errorEnvelope(c, 'Not found'), 404);

    // A staff DID need not have a Vox Pop profile — the console's identity is
    // the DID, and the profile is a nicety for the banner. So a missing or
    // failed profile read degrades to a null handle rather than failing the
    // gate the whole route group depends on.
    let handle: string | null = null;
    try {
        handle = (await loadUserProfile(uid))?.handle ?? null;
    } catch (err) {
        logger.warn({ err, uid }, '[admin/me] profile read failed; rendering without a handle');
    }

    return c.json({
        success: true as const,
        data: AdminIdentitySchema.parse({ did, uid, handle }),
    });
});

/**
 * `GET /api/v1/admin/overview` — health + pipeline (§ 6.1, bands 1 and 2).
 *
 * `buildAdminOverview` resolves every probe's failure into a value, so there is
 * no error path here worth writing: an Antiphony outage renders a red dot, not a
 * 500. See that module on why a console that goes blank during an incident is
 * blank exactly when it is needed.
 *
 * Parsed on the way out rather than trusted. The response is consumed by an RSC
 * that parses it again against the same schema; validating here means a drift
 * between the composer and the contract fails at its source, with a stack, and
 * not in a browser as a malformed-envelope error.
 */
app.get('/overview', ...adminRoute(RATE_LIMITS.read), async (c) => {
    const overview = await buildAdminOverview();
    return c.json({ success: true as const, data: AdminOverviewSchema.parse(overview) });
});

// ---------------------------------------------------------------------------
// Gated, mounted, and not yet built — P1 onward (§ 13)
// ---------------------------------------------------------------------------

// P1 — user search and the composed support view (§ 6.2). Search dispatches on
// the shape of one input: `+` → phone (the ensureUserForPhone *read* path only,
// never the mint path — a search must not create an identity), `did:` → DID,
// `@`/bare → handle prefix, else uid.
app.get('/users', ...adminRoute(RATE_LIMITS.read), (c) => notImplemented(c, 'P1: user search'));
app.get('/users/:uid', ...adminRoute(RATE_LIMITS.read), (c) =>
    notImplemented(c, 'P1: user detail'),
);

// P1 — the only account-level mutation in v1. Requires a typed reason, writes an
// audit entry. Deletion is deliberately not offered (§ 6.2).
//
// NOTE for whoever builds this: the design said "flips Firebase Auth's
// `disabled` flag", and there is no Firebase Auth any more — identity phase 2
// retired it. The flag has to live on our own user record and be enforced by
// `sessionVerifier`, which is a different (and larger) piece of work than the
// one-line SDK call the original note implies.
app.post('/users/:uid/disable', ...adminRoute(RATE_LIMITS.sensitive), (c) =>
    notImplemented(c, 'P1: disable user'),
);

// P3 — unmask a phone number, and log that it happened (§ 10). The reveal is the
// exception to masked-by-default, and its cost is one audit line.
app.post('/users/:uid/reveal', ...adminRoute(RATE_LIMITS.sensitive), (c) =>
    notImplemented(c, 'P3: PII reveal'),
);

// P2 — recent prompts/replies from the app layer (not from Antiphony), with
// canonical fields hydrated per page in batches of ≤50. Never in a loop.
app.get('/content', ...adminRoute(RATE_LIMITS.read), (c) => notImplemented(c, 'P2: content list'));

// P2 — takedown as an app-layer visibility flag, never a canonical mutation
// (§ 8). The UI must say so in words at the point of action: a published prompt
// may still be visible on the AT Protocol network.
app.post('/content/:postId/visibility', ...adminRoute(RATE_LIMITS.sensitive), (c) =>
    notImplemented(c, 'P2: content visibility'),
);

// P3 — ops. Both call their own libraries in-process (`runEnrichmentSweep`,
// `runReplyEnrichment`) rather than making an HTTP round trip to
// `/api/v1/system/*`: going out and back through the shared secret buys nothing
// and would put `SYSTEM_AUTH_TOKEN` on a user-triggered path (§ 6.4).
//
// `hourly` rather than `sensitive` because draining a backlog is legitimately
// repetitive, and both operations are idempotent by construction.
app.post('/ops/enrichment-sweep', ...adminRoute(RATE_LIMITS.hourly), (c) =>
    notImplemented(c, 'P3: enrichment sweep'),
);
app.post('/ops/replies/:postId/reenrich', ...adminRoute(RATE_LIMITS.hourly), (c) =>
    notImplemented(c, 'P3: single-reply re-enrichment'),
);

// P1 — the audit log's read side. Lands *with* the first mutation, never after
// it (§ 7): a mutation that shipped before its audit trail is unattributable
// forever, and no later phase can go back and record it.
app.get('/audit', ...adminRoute(RATE_LIMITS.read), (c) => notImplemented(c, 'P1: audit log'));

export const adminRouter = app;
