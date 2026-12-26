import { Hono } from 'hono';
import type { Context, MiddlewareHandler } from 'hono';
import type { z } from 'zod';
import {
    AdminAuditPageSchema,
    AdminContentDetailSchema,
    AdminContentListSchema,
    AdminContentVisibilityRequestSchema,
    AdminContentVisibilityResultSchema,
    AdminEnrichmentQueueSchema,
    AdminEnrichmentQueueStatusSchema,
    AdminIdentitySchema,
    AdminOverviewSchema,
    AdminProcessingHealthSchema,
    AdminRedriveRequestSchema,
    AdminRedriveResultSchema,
    AdminReportQueueSchema,
    AdminReportResolveRequestSchema,
    AdminReportResolveResultSchema,
    AdminReenrichRequestSchema,
    AdminReenrichResultSchema,
    AdminSweepRequestSchema,
    AdminSweepResultSchema,
    AdminUserDetailSchema,
    AdminUserDisableRequestSchema,
    AdminUserDisableResultSchema,
    AdminUserEraseRequestSchema,
    AdminUserEraseResultSchema,
    AdminUserSearchSchema,
} from 'shared/api-codecs';
import { requireAuth } from '../../../middleware/auth.js';
import { isAdminDid, requireAdmin } from '../../../middleware/admin-auth.js';
import { ErasureIncompleteError, eraseAccount } from '../../../lib/account-erasure.js';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { buildAdminOverview } from '../../../lib/admin-overview.js';
import { buildAdminUserDetail, toAdminUserSummary } from '../../../lib/admin-user-detail.js';
import { runEnrichmentSweep } from '../../../lib/enrichment-sweep.js';
import { runReplyEnrichment } from '../../../lib/reply-enrichment.js';
import { getProcessingHealth, redriveProcessing } from '../../../lib/processing-health.js';
import { getAntiphonyPost } from '../../../lib/antiphony-client.js';
import { resolvePromptAuthors } from '../../../lib/prompt-author.js';
import {
    beginAdminAudit,
    classifyUserQuery,
    completeAdminAudit,
    getAdminUser,
    getDedicatedNumber,
    getPromptStateRow,
    listOpenReportGroups,
    listPromptStates,
    resolveContentReports,
    searchAdminUsers,
    setPromptModeration,
    setUserDisabled,
    listAdminAudit,
    loadUserProfile,
    replyAppEnrichmentService,
    type AdminAuditStart,
} from '../../../lib/ports/bindings.js';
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
 * I/O at all, while a limiter-first order would put a database write in front
 * of every unauthenticated probe. And the `sensitive` bucket is 5 per hour: if
 * an anonymous caller could spend it, they could lock the one operator out of
 * the disable button by hitting the URL six times.
 *
 * ## What is wired versus what answers
 *
 * P0 (`specs/admin-dashboard.md` § 13) shipped the auth boundary and one
 * screen. `GET /me`, `GET /overview`, the Users reads, user disable and erase, Content, the Ops routes (including
 * processing health and redrive) and `GET /audit` are live;
 * every other route in § 5 is mounted with its full middleware stack and
 * answers **501**. That is not a placeholder
 * for its own sake — it means the security boundary exists and is tested for
 * routes whose bodies land in P1–P3, so a later phase adds a handler rather than
 * a handler *and* a gate it might get wrong. `admin.test.ts` asserts the matrix
 * over every route in `ADMIN_ROUTES` below, so a route added without one fails
 * the suite.
 *
 * **Every mutation here goes through `audited()`** (§ 7), which writes the
 * audit row before the action runs and refuses the action if it cannot. The
 * stubs below write nothing because they do nothing.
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
    return [requireAuth({ audiences: ['creator', 'responder', 'api'] }), requireAdmin(), rateLimit(limit)];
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
    { method: 'POST', path: '/users/:uid/erase' },
    { method: 'POST', path: '/users/:uid/reveal' },
    { method: 'GET', path: '/content' },
    { method: 'GET', path: '/content/:postId' },
    { method: 'POST', path: '/content/:postId/visibility' },
    { method: 'GET', path: '/reports' },
    { method: 'POST', path: '/reports/:subjectType/:subjectId/resolve' },
    { method: 'GET', path: '/ops/replies' },
    { method: 'POST', path: '/ops/enrichment-sweep' },
    { method: 'POST', path: '/ops/replies/:postId/reenrich' },
    { method: 'GET', path: '/ops/processing' },
    { method: 'POST', path: '/ops/processing/:postId/redrive' },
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

/**
 * Read and validate a JSON body. Null means the caller has already been
 * answered with a 400 — returned as a tuple so the handler can `return` it.
 */
async function parseBody<S extends z.ZodType>(
    c: Context,
    schema: S,
): Promise<{ ok: true; data: z.infer<S> } | { ok: false; response: Response }> {
    let raw: unknown;
    try {
        raw = await c.req.json();
    } catch {
        return { ok: false, response: c.json(errorEnvelope(c, 'Body must be valid JSON'), 400) };
    }
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
        const message = parsed.error.issues.some((i) => i.path[0] === 'reason')
            ? 'A reason is required'
            : 'Invalid request body';
        return { ok: false, response: c.json(errorEnvelope(c, message), 400) };
    }
    return { ok: true, data: parsed.data };
}

/**
 * Run one console mutation under the audit log (§ 7).
 *
 * The row is written **before** the action, and a failed write refuses it with
 * a 503: an unattributable admin mutation is worse than one that did not
 * happen, and for the ops actions here "did not happen" is the only way to keep
 * that promise — a sweep's model spend cannot be undone after the fact.
 *
 * The outcome is filled in afterwards. If *that* write fails the action has
 * already happened, so the response still reports it; the row stays with a
 * null result, which the Audit screen renders as "outcome not recorded".
 */
async function audited<T extends Record<string, unknown>>(
    c: Context,
    entry: Omit<AdminAuditStart, 'actorDid' | 'requestId'>,
    action: () => Promise<T>,
): Promise<{ ok: true; result: T } | { ok: false; response: Response }> {
    const requestId = c.get('requestId') ?? 'unknown';
    let auditId: string;
    try {
        auditId = await beginAdminAudit({ ...entry, actorDid: c.get('adminDid'), requestId });
    } catch (err) {
        logger.error({ err, action: entry.action, requestId }, '[admin] audit write failed; refusing the action');
        return {
            ok: false,
            response: c.json(
                errorEnvelope(c, 'The audit log is unavailable, so the action was not taken', {
                    code: 'AUDIT_UNAVAILABLE',
                }),
                503,
            ),
        };
    }

    let result: T;
    try {
        result = await action();
    } catch (err) {
        logger.error({ err, action: entry.action, requestId }, '[admin] action threw');
        await recordOutcome(auditId, { error: err instanceof Error ? err.message : 'action threw' });
        return { ok: false, response: c.json(errorEnvelope(c, 'The action failed'), 500) };
    }

    await recordOutcome(auditId, result);
    return { ok: true, result };
}

/** Fill in an audit row's outcome. Logged, never thrown — see `audited()`. */
async function recordOutcome(auditId: string, result: Record<string, unknown>): Promise<void> {
    try {
        await completeAdminAudit(auditId, result);
    } catch (err) {
        logger.error({ err, auditId }, '[admin] audit outcome write failed; row left without a result');
    }
}

/**
 * Antiphony post ids as they appear in this service — opaque, but never
 * anything that needs escaping in a path. Checked before the id is used, so a
 * malformed one is a 400 and never an upstream request.
 */
const POST_ID_PATTERN = /^[A-Za-z0-9._:~-]{1,128}$/;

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
 * `GET /api/v1/admin/overview` — health, pipeline and volume (§ 6.1, bands 1–3).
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
    const overview = await buildAdminOverview(c);
    return c.json({ success: true as const, data: AdminOverviewSchema.parse(overview) });
});

// ---------------------------------------------------------------------------
// Gated, mounted, and not yet built — P1 onward (§ 13)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Users (§ 6.2) — search and the composed support view. Read-only.
// ---------------------------------------------------------------------------

/**
 * `GET /api/v1/admin/users?q=` — one input, dispatched on its shape: `+` →
 * phone (an exact-match read — never the `ensureUserForPhone` mint path, since
 * a search must not create an identity), `did:` → DID, `@`/bare → handle prefix
 * or exact uid, empty → newest accounts.
 *
 * Capped at 25 with `nextCursor` always null: this is a lookup, and an operator
 * who needs a 26th result needs a narrower query rather than a second page.
 */
app.get('/users', ...adminRoute(RATE_LIMITS.read), async (c) => {
    const q = (c.req.query('q') ?? '').slice(0, 256);
    const rows = await searchAdminUsers(q, 25);
    return c.json({
        success: true as const,
        data: AdminUserSearchSchema.parse({
            mode: classifyUserQuery(q).mode,
            items: rows.map(toAdminUserSummary),
            nextCursor: null,
        }),
    });
});

/** `GET /api/v1/admin/users/:uid` — the support view. 404 for an unknown uid. */
app.get('/users/:uid', ...adminRoute(RATE_LIMITS.read), async (c) => {
    const uid = c.req.param('uid');
    if (!uid || uid.length > 128) return c.json(errorEnvelope(c, 'Invalid uid'), 400);

    const detail = await buildAdminUserDetail(uid);
    if (!detail) {
        return c.json(errorEnvelope(c, 'No account with that uid', { code: 'USER_NOT_FOUND' }), 404);
    }
    return c.json({ success: true as const, data: AdminUserDetailSchema.parse(detail) });
});

/**
 * `POST /api/v1/admin/users/:uid/disable` — `{ disabled, reason }`. The
 * reversible block; erasure, below, is the irreversible one.
 *
 * Disabling refuses every new session and deletes the account's refresh
 * families; `setUserDisabled` says what that covers and what it leaves alone.
 * Re-enabling only flips the status back: the user signs in again as normal.
 *
 * Two refusals before anything is audited. A deactivated account is 409: the
 * user deleted it, and this is not the tool for that state. And an operator
 * cannot disable their own account, which would lock the console's only
 * operator out of the console with no way back in but the database.
 */
app.post('/users/:uid/disable', ...adminRoute(RATE_LIMITS.sensitive), async (c) => {
    const uid = c.req.param('uid');
    if (!uid || uid.length > 128) return c.json(errorEnvelope(c, 'Invalid uid'), 400);

    const body = await parseBody(c, AdminUserDisableRequestSchema);
    if (!body.ok) return body.response;
    const { disabled, reason } = body.data;

    if (disabled && uid === c.get('viewerUid')) {
        return c.json(
            errorEnvelope(c, 'You cannot disable your own account', { code: 'SELF_DISABLE' }),
            400,
        );
    }

    const user = await getAdminUser(uid);
    if (!user) {
        return c.json(errorEnvelope(c, 'No account with that uid', { code: 'USER_NOT_FOUND' }), 404);
    }
    if (user.status === 'deactivated') {
        return c.json(
            errorEnvelope(c, 'This account was deactivated by its owner', { code: 'USER_DEACTIVATED' }),
            409,
        );
    }

    const run = await audited(
        c,
        {
            action: disabled ? 'user.disable' : 'user.enable',
            targetType: 'user',
            targetId: uid,
            reason,
            params: { previousStatus: user.status },
        },
        async () => {
            const changed = await setUserDisabled(uid, disabled);
            return AdminUserDisableResultSchema.parse({
                status: disabled ? 'disabled' : 'active',
                changed,
                sessionsRevoked: disabled,
            });
        },
    );
    if (!run.ok) return run.response;
    return c.json({ success: true as const, data: run.result });
});

/**
 * `POST /api/v1/admin/users/:uid/erase` — `{ confirm, reason }`. Permanently
 * erases an account: its posts on Antiphony, its app state, its reply spaces,
 * its avatars and every Postgres row keyed to it (`lib/account-erasure.ts`).
 *
 * ## Why it runs here and not only from a shell
 *
 * Erasing posts means calling Antiphony, and every call is signed with the
 * app's DID key (`APP_DID_SIGNING_KEY`). That key lives only in this Worker's
 * secrets, by design (`infra/did-web/README.md` § Minting it), so an operator
 * shell cannot hold it. The console route runs the same `eraseAccount` the
 * script does, inside the Worker that can.
 *
 * Not a `/system/*` route: a system secret proves which deployable is calling,
 * not which person. This route is behind `requireAdmin()`, so the audit row
 * names the operator's DID.
 *
 * ## Refusals, all before anything is written
 *
 * - `confirm` must be the account's handle (an `@` is ignored, as is case),
 *   or its uid when it has no handle. The console makes the operator type it.
 * - Not your own account, and not any account whose DID is on the admin
 *   allowlist: erasing an operator is done by taking them off the list first.
 * - Not an account holding a dedicated number. Release it in Twilio and clear
 *   the connector first, or it keeps billing and ringing into nothing.
 *
 * ## Audit, and a run that stops partway
 *
 * `eraseAccount` writes its own audit row (`account.erase`) before it touches
 * anything and fills in the outcome at the end, so this does not wrap it in
 * `audited()` — that would write two rows for one erasure. A failed audit
 * write throws before any step runs, so the guarantee is the same.
 *
 * Every step is idempotent. A run that stops partway answers 502
 * `ERASURE_INCOMPLETE`; running it again picks up where it stopped. The
 * account is still listed until the last step, so the button is still there.
 *
 * Rate-limited as `hourly` (20 per hour) rather than the `sensitive` (5 per
 * hour) the other account mutations use: the typed confirmation is the guard
 * against a slip, and clearing out test accounts before a launch is a batch of
 * a dozen or more (`specs/admin-dashboard.md` § 5).
 */
app.post('/users/:uid/erase', ...adminRoute(RATE_LIMITS.hourly), async (c) => {
    const uid = c.req.param('uid');
    if (!uid || uid.length > 128) return c.json(errorEnvelope(c, 'Invalid uid'), 400);

    const body = await parseBody(c, AdminUserEraseRequestSchema);
    if (!body.ok) return body.response;
    const { confirm, reason } = body.data;

    if (uid === c.get('viewerUid')) {
        return c.json(errorEnvelope(c, 'You cannot erase your own account', { code: 'SELF_ERASE' }), 400);
    }

    const user = await getAdminUser(uid);
    if (!user) {
        return c.json(errorEnvelope(c, 'No account with that uid', { code: 'USER_NOT_FOUND' }), 404);
    }

    const expected = (user.handle ?? uid).replace(/^@/, '').toLowerCase();
    if (confirm.replace(/^@/, '').toLowerCase() !== expected) {
        return c.json(
            errorEnvelope(c, user.handle ? "That isn't this account's handle" : "That isn't this account's uid", {
                code: 'CONFIRM_MISMATCH',
            }),
            400,
        );
    }

    if (user.bluesky_did && isAdminDid(user.bluesky_did)) {
        return c.json(
            errorEnvelope(c, 'This account is an operator; remove it from ADMIN_DIDS first', {
                code: 'ADMIN_ACCOUNT',
            }),
            409,
        );
    }

    const number = await getDedicatedNumber(uid);
    if (number) {
        return c.json(
            errorEnvelope(c, `This account holds the dedicated number ${number}; release it first`, {
                code: 'DEDICATED_NUMBER',
            }),
            409,
        );
    }

    const requestId = c.get('requestId') ?? 'unknown';
    try {
        const report = await eraseAccount({ uid, operatorDid: c.get('adminDid'), requestId, reason });
        return c.json({ success: true as const, data: AdminUserEraseResultSchema.parse(report) });
    } catch (err) {
        if (err instanceof ErasureIncompleteError) {
            return c.json(
                errorEnvelope(c, `${err.message}. Nothing is lost by running it again.`, {
                    code: 'ERASURE_INCOMPLETE',
                }),
                502,
            );
        }
        logger.error({ err, uid, requestId }, '[admin] erasure threw');
        return c.json(
            errorEnvelope(c, 'The erasure failed. Nothing is lost by running it again.', { code: 'ERASURE_FAILED' }),
            500,
        );
    }
});

// P3 — unmask a phone number, and log that it happened (§ 10). The reveal is the
// exception to masked-by-default, and its cost is one audit line.
app.post('/users/:uid/reveal', ...adminRoute(RATE_LIMITS.sensitive), (c) =>
    notImplemented(c, 'P3: PII reveal'),
);

// ---------------------------------------------------------------------------
// Content (§ 6.3) and takedown (§ 8) — prompts only
// ---------------------------------------------------------------------------
//
// Prompts only, on purpose. A reply is private to the prompt's owner and never
// published (`specs/data-separation.md`), and the owner can already archive
// one; there is no public surface for an operator to take it down from.

type PromptStateRow = NonNullable<Awaited<ReturnType<typeof getPromptStateRow>>>;

function toContentItem(row: PromptStateRow | null, postId: string) {
    return {
        postId,
        replyCount: row?.replyCount ?? 0,
        lastReplyAt: row?.lastReplyAt ? row.lastReplyAt.toISOString() : null,
        status: row?.status ?? 'live',
        hidden: row?.hiddenAt
            ? { hiddenAt: row.hiddenAt.toISOString(), reason: row.hiddenReason, by: row.hiddenBy }
            : null,
        viewCount: row?.viewCount ?? null,
        listenCount: row?.listenCount ?? null,
        lastActivityAt: row ? row.updatedAt.toISOString() : null,
    } as const;
}

/**
 * Read one post from Antiphony as an anonymous viewer and require a prompt.
 * `null` data means "not a prompt we can show"; `ok: false` is an upstream
 * failure the caller reports as 502 rather than as "not found".
 */
async function readPrompt(c: Context, postId: string) {
    const res = await getAntiphonyPost(c, postId);
    if (!res.ok) {
        return res.status === 404 || res.status === 401 || res.status === 403
            ? { ok: true as const, post: null }
            : { ok: false as const };
    }
    return { ok: true as const, post: res.data && res.data.kind === 'prompt' ? res.data : null };
}

/**
 * `GET /api/v1/admin/content?filter=hidden|recent` — the prompts an operator
 * has hidden, or the most recently active ones. App-layer rows only: no
 * Antiphony read per item (the N+1 rule), so the screen links each id to its
 * detail rather than showing titles. Capped at 50.
 */
app.get('/content', ...adminRoute(RATE_LIMITS.read), async (c) => {
    const filter = c.req.query('filter') ?? 'hidden';
    if (filter !== 'hidden' && filter !== 'recent') {
        return c.json(errorEnvelope(c, 'Unknown filter'), 400);
    }
    const rows = await listPromptStates(filter, 50);
    return c.json({
        success: true as const,
        data: AdminContentListSchema.parse({
            filter,
            items: rows.map((r) => toContentItem(r, r.postId)),
            nextCursor: null,
        }),
    });
});

/** `GET /api/v1/admin/content/:postId` — one prompt, canonical and app fields together. */
app.get('/content/:postId', ...adminRoute(RATE_LIMITS.read), async (c) => {
    const postId = c.req.param('postId');
    if (!POST_ID_PATTERN.test(postId)) return c.json(errorEnvelope(c, 'Invalid post id'), 400);

    const [read, row] = await Promise.all([readPrompt(c, postId), getPromptStateRow(postId)]);
    if (!read.ok) return c.json(errorEnvelope(c, 'Antiphony did not answer'), 502);
    if (!read.post) {
        return c.json(errorEnvelope(c, 'No prompt with that id', { code: 'NOT_FOUND' }), 404);
    }

    const post = read.post;
    const author = (await resolvePromptAuthors([post.authorId])).get(post.authorId);
    return c.json({
        success: true as const,
        data: AdminContentDetailSchema.parse({
            ...toContentItem(row, postId),
            authorId: post.authorId,
            authorHandle: author?.handle || null,
            title: post.record.title ?? null,
            text: post.record.text,
            createdAt: post.record.createdAt ? new Date(post.record.createdAt).toISOString() : null,
            audioUrl: post.embed?.url ?? null,
            transcript: post.embed?.transcript?.text ?? null,
            transcribe: post.embed?.processing?.transcribe ?? null,
        }),
    });
});

/**
 * `POST /api/v1/admin/content/:postId/visibility` — `{ hidden, reason }`.
 *
 * Takedown as an app-layer flag, never a canonical mutation (§ 8). A hidden
 * prompt 404s for everyone but its author, drops out of the public profile
 * list, and refuses new replies. The Antiphony record is untouched, so a
 * published prompt may still be visible on the AT Protocol network; the screen
 * says so at the button.
 *
 * The post is read from Antiphony first, so a row is never written for an id
 * that is not a prompt. If Antiphony does not answer, nothing is hidden: a
 * takedown recorded against a post we could not confirm is worse than a retry.
 *
 * `hourly` (20) rather than the `sensitive` (5) § 5 listed. The bucket is per
 * client, shared with user disable, and a spam wave is exactly when an operator
 * needs a sixth takedown inside the hour. The gate runs before the limiter, so
 * nobody but an admin can spend it either way.
 */
app.post('/content/:postId/visibility', ...adminRoute(RATE_LIMITS.hourly), async (c) => {
    const postId = c.req.param('postId');
    if (!POST_ID_PATTERN.test(postId)) return c.json(errorEnvelope(c, 'Invalid post id'), 400);

    const body = await parseBody(c, AdminContentVisibilityRequestSchema);
    if (!body.ok) return body.response;
    const { hidden, reason } = body.data;

    const read = await readPrompt(c, postId);
    if (!read.ok) return c.json(errorEnvelope(c, 'Antiphony did not answer, so nothing was changed'), 502);
    if (!read.post) {
        return c.json(errorEnvelope(c, 'No prompt with that id', { code: 'NOT_FOUND' }), 404);
    }

    const actorDid = c.get('adminDid');
    const run = await audited(
        c,
        {
            action: hidden ? 'content.hide' : 'content.unhide',
            targetType: 'post',
            targetId: postId,
            reason,
            params: { authorId: read.post.authorId },
        },
        async () => {
            await setPromptModeration(postId, hidden ? { hidden: true, reason, by: actorDid } : { hidden: false });
            return AdminContentVisibilityResultSchema.parse({ postId, hidden });
        },
    );
    if (!run.ok) return run.response;
    return c.json({ success: true as const, data: run.result });
});

// ---------------------------------------------------------------------------
// Reports (docs/moderation.md) — what readers flagged, and what was done
// ---------------------------------------------------------------------------

/**
 * `GET /api/v1/admin/reports` — the open queue: one row per reported prompt,
 * the one waiting longest first. App-layer rows only, like the Content list:
 * each id links to the Content detail for the prompt itself. Capped at 50.
 */
app.get('/reports', ...adminRoute(RATE_LIMITS.read), async (c) => {
    const groups = await listOpenReportGroups(50);
    return c.json({
        success: true as const,
        data: AdminReportQueueSchema.parse({
            items: groups.map((g) => ({
                subjectType: g.subjectType,
                subjectId: g.subjectId,
                openCount: g.openCount,
                reasons: g.reasons,
                firstReportedAt: g.firstReportedAt.toISOString(),
                lastReportedAt: g.lastReportedAt.toISOString(),
                details: g.details,
                hidden: g.hidden
                    ? { hiddenAt: g.hidden.hiddenAt.toISOString(), reason: g.hidden.reason, by: g.hidden.by }
                    : null,
                privateAuthorUid: g.privateAuthorUid,
            })),
            nextCursor: null,
        }),
    });
});

/**
 * `POST /api/v1/admin/reports/:subjectType/:subjectId/resolve` —
 * `{ action: 'hide' | 'dismiss', reason }`.
 *
 * Closes every open report on the subject in one step. `hide` also takes the
 * prompt down, through the same flag as `POST /content/:postId/visibility`, so
 * a report handled here and a takedown made from the Content screen are the
 * same thing; it reads the prompt from Antiphony first for the same reason that
 * route does. `dismiss` changes nothing but the reports.
 *
 * One audit row (`report.hide` / `report.dismiss`) covers both halves: the
 * takedown is part of resolving the reports, not a second decision. Already
 * hidden is fine: `hide` re-records the takedown with this reason. `resolved:
 * 0` means nothing was open, which is how a second operator on a stale screen
 * learns someone else got there first.
 */
app.post('/reports/:subjectType/:subjectId/resolve', ...adminRoute(RATE_LIMITS.hourly), async (c) => {
    const subjectType = c.req.param('subjectType');
    const subjectId = c.req.param('subjectId');
    if (subjectType !== 'prompt') return c.json(errorEnvelope(c, 'Unknown subject type'), 400);
    if (!POST_ID_PATTERN.test(subjectId)) return c.json(errorEnvelope(c, 'Invalid post id'), 400);

    const body = await parseBody(c, AdminReportResolveRequestSchema);
    if (!body.ok) return body.response;
    const { action, reason } = body.data;

    let authorId: string | undefined;
    if (action === 'hide') {
        const read = await readPrompt(c, subjectId);
        if (!read.ok) return c.json(errorEnvelope(c, 'Antiphony did not answer, so nothing was changed'), 502);
        if (!read.post) {
            return c.json(errorEnvelope(c, 'No prompt with that id', { code: 'NOT_FOUND' }), 404);
        }
        authorId = read.post.authorId;
    }

    const actorDid = c.get('adminDid');
    const run = await audited(
        c,
        {
            action: `report.${action}`,
            targetType: 'post',
            targetId: subjectId,
            reason,
            params: authorId ? { authorId } : {},
        },
        async () => {
            if (action === 'hide') {
                await setPromptModeration(subjectId, { hidden: true, reason, by: actorDid });
            }
            const resolved = await resolveContentReports('prompt', subjectId, action, actorDid);
            return AdminReportResolveResultSchema.parse({ subjectType: 'prompt', subjectId, action, resolved });
        },
    );
    if (!run.ok) return run.response;
    return c.json({ success: true as const, data: run.result });
});

// ---------------------------------------------------------------------------
// Ops (§ 6.4) — landed ahead of P1, with the audit log it depends on
// ---------------------------------------------------------------------------
//
// Both mutations call their own libraries in-process (`runEnrichmentSweep`,
// `runReplyEnrichment`) rather than making an HTTP round trip to
// `/api/v1/system/*`: going out and back through the shared secret buys nothing
// and would put `SYSTEM_AUTH_TOKEN` on a user-triggered path.
//
// `hourly` rather than `sensitive` because draining a backlog is legitimately
// repetitive, and both operations are idempotent by construction.

/**
 * `GET /api/v1/admin/ops/replies?status=pending|error|gated` — the replies
 * behind an Overview tile, oldest attempt first, so an operator can see which
 * ones they are and re-run one. Capped at 50: this is a lookup, not an export.
 */
app.get('/ops/replies', ...adminRoute(RATE_LIMITS.read), async (c) => {
    const status = AdminEnrichmentQueueStatusSchema.safeParse(c.req.query('status') ?? 'error');
    if (!status.success) return c.json(errorEnvelope(c, 'Unknown status'), 400);

    const records = await replyAppEnrichmentService.listByAiStatus(status.data, 50);
    const items = records.map((r) => ({
        postId: r.id,
        aiStatus: r.aiStatus ?? status.data,
        aiError: r.aiError ?? null,
        aiAttemptedAt: r.aiAttemptedAt instanceof Date ? r.aiAttemptedAt.toISOString() : null,
    }));

    return c.json({
        success: true as const,
        data: AdminEnrichmentQueueSchema.parse({ status: status.data, items }),
    });
});

/** `POST /api/v1/admin/ops/enrichment-sweep` — one reconciliation pass, by hand. */
app.post('/ops/enrichment-sweep', ...adminRoute(RATE_LIMITS.hourly), async (c) => {
    const body = await parseBody(c, AdminSweepRequestSchema);
    if (!body.ok) return body.response;
    const { reason, ...options } = body.data;

    const run = await audited(
        c,
        { action: 'ops.sweep', targetType: 'system', targetId: 'enrichment-sweep', reason, params: options },
        async () => AdminSweepResultSchema.parse(await runEnrichmentSweep(options)),
    );
    if (!run.ok) return run.response;
    return c.json({ success: true as const, data: run.result });
});

/**
 * `POST /api/v1/admin/ops/replies/:postId/reenrich` — re-run enrichment for one
 * reply. 404 when there is no enrichment record for the id: every reply gets
 * one at the create seam, so an absent record means a wrong id, and running
 * anyway would write a row for a post this app never created.
 */
app.post('/ops/replies/:postId/reenrich', ...adminRoute(RATE_LIMITS.hourly), async (c) => {
    const postId = c.req.param('postId');
    if (!POST_ID_PATTERN.test(postId)) return c.json(errorEnvelope(c, 'Invalid post id'), 400);

    const body = await parseBody(c, AdminReenrichRequestSchema);
    if (!body.ok) return body.response;

    const existing = await replyAppEnrichmentService.get(postId);
    if (!existing) {
        return c.json(errorEnvelope(c, 'No enrichment record for that reply', { code: 'NOT_FOUND' }), 404);
    }

    const force = body.data.force ?? false;
    const run = await audited(
        c,
        {
            action: 'ops.reenrich',
            targetType: 'post',
            targetId: postId,
            reason: body.data.reason,
            params: { force, previousStatus: existing.aiStatus ?? null },
        },
        async () => AdminReenrichResultSchema.parse(await runReplyEnrichment(postId, { force })),
    );
    if (!run.ok) return run.response;
    return c.json({ success: true as const, data: run.result });
});

/**
 * `GET /api/v1/admin/ops/processing` — Antiphony's processing health for this
 * tenant: per-stage status counts, posts stuck in `pending`, and posts with a
 * failed stage and why. The audio pipeline runs upstream, so this is a pass-
 * through. An unreachable Antiphony is still a 200, with `health: null` and
 * the reason, so the screen can say what is wrong (see the codec).
 */
app.get('/ops/processing', ...adminRoute(RATE_LIMITS.read), async (c) => {
    const health = await getProcessingHealth(c);
    const data = health.ok ? { health: health.data } : { health: null, unavailableReason: health.message };
    return c.json({ success: true as const, data: AdminProcessingHealthSchema.parse(data) });
});

/**
 * `POST /api/v1/admin/ops/processing/:postId/redrive` — put one post's audio
 * processing back on Antiphony's queue.
 *
 * This is the only way to re-queue a stuck reply. Antiphony's author-facing
 * `reprocessPost` needs the post's author as the acting actor, and a
 * voicemail's author is the caller, whom this app cannot act as.
 *
 * Audited like every console mutation, and on `hourly` with the other Ops
 * actions. `retryFailed` re-runs failed stages, which spends again on denoise,
 * so it is recorded in the audit params.
 */
app.post('/ops/processing/:postId/redrive', ...adminRoute(RATE_LIMITS.hourly), async (c) => {
    const postId = c.req.param('postId');
    if (!POST_ID_PATTERN.test(postId)) return c.json(errorEnvelope(c, 'Invalid post id'), 400);

    const body = await parseBody(c, AdminRedriveRequestSchema);
    if (!body.ok) return body.response;
    const retryFailed = body.data.retryFailed ?? false;

    // The upstream outcome is the audit result either way, so a refusal
    // (unknown id, no processing requested) is recorded as what happened rather
    // than as a thrown action.
    const run = await audited(
        c,
        {
            action: 'ops.redrive',
            targetType: 'post',
            targetId: postId,
            reason: body.data.reason,
            params: { retryFailed },
        },
        async () => {
            const outcome = await redriveProcessing(c, postId, retryFailed);
            return outcome.ok
                ? { ok: true as const, ...outcome.data }
                : { ok: false as const, status: outcome.status, message: outcome.message };
        },
    );
    if (!run.ok) return run.response;
    if (!run.result.ok) {
        const status = run.result.status === 404 ? 404 : run.result.status === 400 ? 400 : 502;
        return c.json(errorEnvelope(c, run.result.message), status);
    }
    const { ok: _ok, ...data } = run.result;
    return c.json({ success: true as const, data: AdminRedriveResultSchema.parse(data) });
});

/**
 * `GET /api/v1/admin/audit?cursor=` — the audit log's read side (§ 7), newest
 * first. Reads are themselves unaudited: auditing every GET produces a log
 * nobody reads.
 */
app.get('/audit', ...adminRoute(RATE_LIMITS.read), async (c) => {
    const cursor = c.req.query('cursor') || null;
    if (cursor !== null && !/^\d{1,19}$/.test(cursor)) {
        return c.json(errorEnvelope(c, 'Invalid cursor'), 400);
    }

    const page = await listAdminAudit({ cursor, limit: 50 });
    return c.json({ success: true as const, data: AdminAuditPageSchema.parse(page) });
});

export const adminRouter = app;
