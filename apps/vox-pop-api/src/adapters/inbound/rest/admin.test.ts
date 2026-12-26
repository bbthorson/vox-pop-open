import { describe, it, expect, vi, beforeEach } from 'vitest';
import { asUser, asResponder, jsonRequest } from '../../../testing/requests.js';
import {
    antiphonyError,
    antiphonyOk,
    makeAntiphonyPost,
    makeConnectorConfig,
    makeProfile,
    makeScreeningRule,
    profileMap,
} from '../../../testing/factories.js';

/**
 * Tests for `/api/v1/admin/*` — the operator console's surface
 * (`specs/admin-dashboard.md` §§ 3.5, 5, 6.1, 12).
 *
 * **The auth matrix is the point of this file.** Everything else here is a
 * detail; the loop over `ADMIN_ROUTES` × four identities is the test that keeps
 * the console from becoming an authenticated-user-reachable admin API. It runs
 * over the route *list*, and a separate test holds that list to the router's
 * registered routes in both directions — so a route added without a test fails
 * the suite rather than shipping ungated.
 *
 * The row that matters most is **a session with a uid but no `did` claim**. That
 * is what an `apps/public` phone-OTP responder holds: a perfectly valid session,
 * for a real uid, minted by a door that proves no DID. If that row ever returns
 * anything but 404, the allowlist has stopped being DID-keyed and anyone with a
 * phone can reach the console.
 */

// Mocked at `lib/ports/bindings.js` — the seam the routes import — rather than
// at the Postgres binding, so the test needs no
// database. Spread rather than replaced: `app.ts` mounts every router and they all
// read this module.
vi.mock('../../../lib/ports/bindings.js', async (orig) => {
    const actual = await orig<typeof import('../../../lib/ports/bindings.js')>();
    return {
        ...actual,
        loadUserProfile: vi.fn(),
        beginAdminAudit: vi.fn(),
        completeAdminAudit: vi.fn(),
        listAdminAudit: vi.fn(),
        searchAdminUsers: vi.fn(),
        getAdminUser: vi.fn(),
        getDedicatedNumber: vi.fn(),
        setUserDisabled: vi.fn(),
        getPromptStateRow: vi.fn(),
        listPromptStates: vi.fn(),
        setPromptModeration: vi.fn(),
        listOpenReportGroups: vi.fn(),
        resolveContentReports: vi.fn(),
        countOpenReports: vi.fn(),
        loadUserProfiles: vi.fn(),
        isUserDisabled: vi.fn(),
        listAdminUserOrgs: vi.fn(),
        hasSipEnrichment: vi.fn(),
        getVoicemailRouting: vi.fn(),
        connectorConfigService: { ...actual.connectorConfigService, getConfig: vi.fn() },
        screeningService: { ...actual.screeningService, listRules: vi.fn() },
        replyAppEnrichmentService: {
            ...actual.replyAppEnrichmentService,
            countPipeline: vi.fn(),
            listByAiStatus: vi.fn(),
            get: vi.fn(),
        },
    };
});

// The ops handlers' libraries. Mocked so these tests assert the route's
// contract — audit first, then the action — and not Antiphony or Gemini.
vi.mock('../../../lib/enrichment-sweep.js', () => ({ runEnrichmentSweep: vi.fn() }));
vi.mock('../../../lib/reply-enrichment.js', () => ({ runReplyEnrichment: vi.fn() }));
vi.mock('../../../lib/processing-health.js', () => ({ getProcessingHealth: vi.fn(), redriveProcessing: vi.fn() }));
// Erasure itself is tested in `account-erasure.test.ts`; here, only the route's
// refusals and how it reports the outcome. The error class stays real.
vi.mock('../../../lib/account-erasure.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/account-erasure.js')>()),
    eraseAccount: vi.fn(),
}));

// Only the read helpers, which the user detail and content routes use.
vi.mock('../../../lib/antiphony-client.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/antiphony-client.js')>()),
    getAntiphonyPost: vi.fn(),
    listAntiphonyPosts: vi.fn(),
}));

vi.mock('../../../lib/auth/session-verifier.js', () =>
    import('../../../testing/session.js').then((m) => m.sessionVerifierModule()),
);

// The rate-limit store reaches Neon, which is unconfigured here, so every
// check throws and the limiter's circuit breaker fails **open** — documented
// behaviour, and the reason these tests see handler responses rather than 429s.
// Left real rather than mocked: the middleware order this suite cares about
// (gate BEFORE limiter) is only meaningful if the limiter is actually mounted.

const { app } = await import('../../../app.js');
const { ADMIN_ROUTES, adminRouter } = await import('./admin.js');
const { sessionVerifier } = await import('../../../lib/auth/session-verifier.js');
const {
    loadUserProfile,
    replyAppEnrichmentService,
    beginAdminAudit,
    completeAdminAudit,
    listAdminAudit,
    searchAdminUsers,
    getAdminUser,
    getDedicatedNumber,
    setUserDisabled,
    getPromptStateRow,
    listPromptStates,
    setPromptModeration,
    listOpenReportGroups,
    resolveContentReports,
    countOpenReports,
    loadUserProfiles,
    listAdminUserOrgs,
    hasSipEnrichment,
    getVoicemailRouting,
    connectorConfigService,
    screeningService,
} = await import('../../../lib/ports/bindings.js');
const { getAntiphonyPost, listAntiphonyPosts } = await import('../../../lib/antiphony-client.js');
const { resetTenantStatsCacheForTests } = await import('../../../lib/tenant-stats.js');
const { runEnrichmentSweep } = await import('../../../lib/enrichment-sweep.js');
const { runReplyEnrichment } = await import('../../../lib/reply-enrichment.js');
const { getProcessingHealth, redriveProcessing } = await import('../../../lib/processing-health.js');
const { eraseAccount, ErasureIncompleteError } = await import('../../../lib/account-erasure.js');

// The harness session carries only uid + audience. Admin access is keyed on a
// `did` claim, so tests that need one mock `verifyToken` directly (the request
// still sends `asUser(...)`); uid-only identities use the harness tokens as is.
const ADMIN_DID = 'did:plc:allowlisted00000000000000';

/** One prompt as Antiphony returns it to an anonymous read. */
const PROMPT_POST = makeAntiphonyPost({
    id: 'p-target',
    authorId: 'u-target',
    record: { text: 'what did you think?', title: 'Episode 12', createdAt: '2026-09-01T00:00:00.000Z' },
    viewer: {},
});

/** One `users` row as the directory adapter returns it. */
const USER_ROW = {
    uid: 'u-target',
    handle: 'brad',
    display_name: 'Brad',
    email: 'b@example.com',
    phone_number: '+15555550101',
    bluesky_handle: 'brad.bsky.social',
    bluesky_did: 'did:plc:brad',
    tier: 'creator_pro',
    tier_source: 'manual',
    tier_granted_at: new Date('2026-09-01T00:00:00Z'),
    tier_granted_by: 'grant-tier.mjs',
    status: 'active',
    last_seen_at: null,
    created_at: new Date('2026-08-01T00:00:00Z'),
};
const OTHER_DID = 'did:plc:stranger000000000000000';

beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv('ADMIN_DIDS', `${ADMIN_DID},did:plc:secondstaff0000000000000`);
    // The overview's Antiphony probe reports the stub rather than dialling a
    // platform that `dev:stack` (and this suite) never runs.
    vi.stubEnv('VOXPOP_ANTIPHONY_STUB', 'true');
    // The overview's tenant stats are cached in module scope; each test starts cold.
    resetTenantStatsCacheForTests();
});

/** Turn a route pattern into a request path. */
function concretePath(path: string): string {
    return `/api/v1/admin${path
        .replace(':uid', 'u-target')
        .replace(':postId', 'p-target')
        .replace(':subjectType', 'prompt')
        .replace(':subjectId', 'p-target')}`;
}

function call(route: { method: string; path: string }, headers: Record<string, string> = {}) {
    const init: RequestInit = { method: route.method, headers };
    if (route.method === 'POST') {
        init.headers = { 'content-type': 'application/json', ...headers };
        init.body = JSON.stringify({});
    }
    return app().request(concretePath(route.path), init);
}

// ===========================================================================
// The matrix
// ===========================================================================

describe('admin surface authorization matrix', () => {
    /**
     * Four identities, one expected status each, for every route.
     *
     * 401 vs 404 is the split that matters: `requireAuth()` answers "no
     * credential" honestly, because that is not a secret. Past it,
     * `requireAdmin()` answers everything with 404 so that a caller cannot
     * distinguish "you are not an admin" from "there is nothing here" — see
     * § 3.5 on why a prober must not learn the surface exists.
     */
    const identities = [
        {
            name: 'no credential at all',
            expected: 401,
            arrange: (): Record<string, string> => {
                return {};
            },
        },
        {
            name: 'a valid session with a uid but NO did claim (a phone-OTP responder)',
            expected: 404,
            arrange: () => {
                return asResponder('u-responder');
            },
        },
        {
            name: 'a valid session whose DID is not on the allowlist',
            expected: 404,
            arrange: () => {
                vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({
                    uid: 'u-stranger',
                    audience: 'creator',
                    did: OTHER_DID,
                });
                return asUser('u-stranger');
            },
        },
    ] as const;

    for (const identity of identities) {
        describe(identity.name, () => {
            for (const route of ADMIN_ROUTES) {
                it(`${route.method} ${route.path} → ${identity.expected}`, async () => {
                    const headers = identity.arrange();
                    const res = await call(route, headers);
                    expect(res.status).toBe(identity.expected);
                });
            }
        });
    }

    describe('an allowlisted DID', () => {
        for (const route of ADMIN_ROUTES) {
            it(`${route.method} ${route.path} → reaches the handler`, async () => {
                vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({
                    uid: 'u-admin',
                    audience: 'creator',
                    did: ADMIN_DID,
                });
                vi.mocked(loadUserProfile).mockResolvedValue(null);
                vi.mocked(listAdminAudit).mockResolvedValue({ items: [], nextCursor: null });
                vi.mocked(searchAdminUsers).mockResolvedValue([]);
                vi.mocked(getAdminUser).mockResolvedValue(USER_ROW);
                vi.mocked(listPromptStates).mockResolvedValue([]);
                vi.mocked(listOpenReportGroups).mockResolvedValue([]);
                vi.mocked(getPromptStateRow).mockResolvedValue(null);
                vi.mocked(getAntiphonyPost).mockResolvedValue(antiphonyOk(PROMPT_POST));
                vi.mocked(listAntiphonyPosts).mockResolvedValue(antiphonyOk({ items: [], nextCursor: null }));
                vi.mocked(loadUserProfiles).mockResolvedValue(profileMap());
                vi.mocked(replyAppEnrichmentService.listByAiStatus).mockResolvedValue([]);
                vi.mocked(getProcessingHealth).mockResolvedValue({ ok: true, data: PROCESSING_HEALTH });
                vi.mocked(replyAppEnrichmentService.countPipeline).mockResolvedValue({
                    pending: 0,
                    stuck: 0,
                    retrying: 0,
                    scoredRecently: 0,
                    scored: 0,
                    errors: 0,
                    gated: 0,
                    total: 0,
                });

                const res = await call(route, asUser('u-admin'));

                // Not a status assertion per route: P0 implements two of these
                // and stubs the rest at 501. What must hold for ALL of them is
                // that the gate let the request through — anything but 401/404
                // proves that, and stays true as later phases replace stubs
                // with real handlers.
                expect([401, 404]).not.toContain(res.status);
            });
        }
    });
});

describe('fail-closed configuration', () => {
    /**
     * The behavior a misconfigured deploy depends on. An unset `ADMIN_DIDS`
     * must mean *no admins*, never "allow everyone" — the same posture
     * `requireSystemAuth()` takes on a missing `SYSTEM_AUTH_TOKEN`.
     */
    for (const raw of [undefined, '', '   ', ',,']) {
        it(`404s every admin route when ADMIN_DIDS is ${JSON.stringify(raw)}`, async () => {
            vi.stubEnv('ADMIN_DIDS', raw);

            vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({
                uid: 'u-admin',
                audience: 'creator',
                did: ADMIN_DID,
            });

            for (const route of ADMIN_ROUTES) {
                const res = await call(route, asUser('u-admin'));
                expect(res.status, `${route.method} ${route.path}`).toBe(404);
            }
        });
    }
});

describe('ADMIN_ROUTES is the whole surface', () => {
    /**
     * Holds the exported list to the router's registered routes in **both**
     * directions. Without this, the matrix above is only as good as someone
     * remembering to extend a const — which is exactly the kind of memory an
     * ungated admin endpoint gets shipped on.
     */
    it('matches the router exactly', () => {
        // Hono registers one entry per handler, so a route with three
        // middlewares appears three times. Dedupe to compare surfaces.
        const registered = new Set(adminRouter.routes.map((r) => `${r.method} ${r.path}`));
        const declared = new Set(ADMIN_ROUTES.map((r) => `${r.method} ${r.path}`));

        expect([...registered].sort()).toEqual([...declared].sort());
    });

    it('gates every route with both requireAuth and requireAdmin', () => {
        // Three handlers per route — requireAuth, requireAdmin, rateLimit —
        // plus the handler itself. A route registered with fewer has lost a
        // middleware, and this is the cheapest possible detector for that.
        const perRoute = new Map<string, number>();
        for (const r of adminRouter.routes) {
            const key = `${r.method} ${r.path}`;
            perRoute.set(key, (perRoute.get(key) ?? 0) + 1);
        }

        for (const [key, count] of perRoute) {
            expect(count, `${key} is missing middleware`).toBe(4);
        }
    });
});

// ===========================================================================
// The two routes P0 actually implements
// ===========================================================================

describe('GET /api/v1/admin/me', () => {
    const asAdmin = () => {
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({
            uid: 'u-admin',
            audience: 'creator',
            did: ADMIN_DID,
        });
    };

    it('returns the acting DID, uid, and handle', async () => {
        asAdmin();
        vi.mocked(loadUserProfile).mockResolvedValue(makeProfile({ id: 'u-admin', handle: 'brad' }));

        const res = await app().request('/api/v1/admin/me', {
            headers: asUser('u-admin'),
        });

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data).toEqual({ did: ADMIN_DID, uid: 'u-admin', handle: 'brad' });
    });

    it('degrades to a null handle when the profile read fails', async () => {
        // A staff DID need not have a Vox Pop profile at all, and the console's
        // identity is the DID. Failing the gate because the banner lost its
        // nicety would take the whole route group down.
        asAdmin();
        vi.mocked(loadUserProfile).mockRejectedValue(new Error('the database is down'));

        const res = await app().request('/api/v1/admin/me', {
            headers: asUser('u-admin'),
        });

        expect(res.status).toBe(200);
        expect((await res.json()).data.handle).toBeNull();
    });
});

describe('GET /api/v1/admin/overview', () => {
    const asAdmin = () => {
        vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({
            uid: 'u-admin',
            audience: 'creator',
            did: ADMIN_DID,
        });
    };

    it('reports health and the pipeline band', async () => {
        asAdmin();
        vi.mocked(replyAppEnrichmentService.countPipeline).mockResolvedValue({
            pending: 12,
            stuck: 3,
            retrying: 2,
            scoredRecently: 40,
            scored: 55,
            errors: 1,
            gated: 5,
            total: 61,
        });

        const res = await app().request('/api/v1/admin/overview', {
            headers: asUser('u-admin'),
        });

        expect(res.status).toBe(200);
        const { data } = await res.json();
        expect(data.pipeline).toEqual({
            pending: 12,
            stuck: 3,
            retrying: 2,
            scoredRecently: 40,
            scored: 55,
            errors: 1,
            gated: 5,
        });
        expect(data.health.antiphony.stub).toBe(true);
        expect(data.windows).toEqual({ stuckAfterMinutes: 60, scoredWithinHours: 24 });
    });

    it('counts open reports, and says unavailable rather than 0 when it cannot', async () => {
        asAdmin();
        vi.mocked(countOpenReports).mockResolvedValueOnce(4);
        const first = await app().request('/api/v1/admin/overview', { headers: asUser('u-admin') });
        expect((await first.json()).data.openReports).toBe(4);

        vi.mocked(countOpenReports).mockRejectedValueOnce(new Error('database offline'));
        const second = await app().request('/api/v1/admin/overview', { headers: asUser('u-admin') });
        expect(second.status).toBe(200);
        expect((await second.json()).data.openReports).toBeNull();
    });

    it('reports the volume band: Antiphony stats beside the app-layer reply count', async () => {
        asAdmin();
        vi.mocked(replyAppEnrichmentService.countPipeline).mockResolvedValue({
            pending: 0,
            stuck: 0,
            retrying: 0,
            scoredRecently: 0,
            scored: 0,
            errors: 0,
            gated: 0,
            total: 7,
        });

        const res = await app().request('/api/v1/admin/overview', { headers: asUser('u-admin') });

        expect(res.status).toBe(200);
        const { data } = await res.json();
        // The stub's fixture: five prompts, three replies, nothing remote.
        expect(data.volume.antiphony.posts.totals).toEqual({ posts: 8, prompts: 5, replies: 3 });
        expect(data.volume.antiphony.remotePosts.totals).toEqual({ posts: 0, prompts: 0, replies: 0 });
        expect(typeof data.volume.antiphony.asOf).toBe('string');
        expect(data.volume.appLayer).toEqual({ replies: 7 });
        expect(data.volume.stub).toBe(true);
        // `total` feeds the volume band only; the pipeline tiles do not carry it.
        expect(data.pipeline).not.toHaveProperty('total');
    });

    it('nulls the volume band, without failing the route, when getStats fails', async () => {
        asAdmin();
        vi.stubEnv('VOXPOP_ANTIPHONY_STUB', undefined);
        vi.stubEnv('ANTIPHONY_API_BASE_URL', 'https://api.test');
        const { generateKeyPair, exportJWK } = await import('jose');
        const { resetAppDidKeyForTests } = await import('../../../lib/antiphony-service-auth.js');
        const { privateKey } = await generateKeyPair('ES256', { extractable: true });
        vi.stubEnv('APP_DID_SIGNING_KEY', JSON.stringify({ ...(await exportJWK(privateKey)), kid: '#atproto', alg: 'ES256' }));
        resetAppDidKeyForTests();
        // Health answers; the stats method is rate limited.
        vi.stubGlobal(
            'fetch',
            vi.fn(async (url: string) =>
                url.includes('/xrpc/')
                    ? new Response(JSON.stringify({ error: 'RateLimitExceeded', message: 'slow down' }), {
                          status: 429,
                          headers: { 'content-type': 'application/json' },
                      })
                    : new Response('ok', { status: 200 }),
            ),
        );
        vi.mocked(replyAppEnrichmentService.countPipeline).mockResolvedValue({
            pending: 1,
            stuck: 0,
            retrying: 0,
            scoredRecently: 0,
            scored: 0,
            errors: 0,
            gated: 0,
            total: 3,
        });

        const res = await app().request('/api/v1/admin/overview', { headers: asUser('u-admin') });

        expect(res.status).toBe(200);
        const { data } = await res.json();
        expect(data.volume).toBeNull();
        expect(data.health.antiphony.ok).toBe(true);
        expect(data.pipeline.pending).toBe(1);
    });

    it('keeps the volume band but nulls its app-layer half when the store cannot answer', async () => {
        asAdmin();
        vi.mocked(replyAppEnrichmentService.countPipeline).mockRejectedValue(new Error('store unavailable'));

        const res = await app().request('/api/v1/admin/overview', { headers: asUser('u-admin') });

        expect(res.status).toBe(200);
        const { data } = await res.json();
        expect(data.pipeline).toBeNull();
        expect(data.volume.antiphony.posts.totals.prompts).toBe(5);
        expect(data.volume.appLayer).toBeNull();
    });

    it('renders a red dot rather than 500-ing when Antiphony is unreachable', async () => {
        // The design constraint from § 6.1: each band degrades independently. A
        // console that goes blank during an incident is blank exactly when it
        // is needed.
        asAdmin();
        vi.stubEnv('VOXPOP_ANTIPHONY_STUB', undefined);
        vi.stubGlobal(
            'fetch',
            vi.fn().mockRejectedValue(new Error('ECONNREFUSED')),
        );
        vi.mocked(replyAppEnrichmentService.countPipeline).mockResolvedValue({
            pending: 0,
            stuck: 0,
            retrying: 0,
            scoredRecently: 0,
            scored: 0,
            errors: 0,
            gated: 0,
            total: 0,
        });

        const res = await app().request('/api/v1/admin/overview', {
            headers: asUser('u-admin'),
        });

        expect(res.status).toBe(200);
        const { data } = await res.json();
        expect(data.health.antiphony.ok).toBe(false);
        expect(data.pipeline).not.toBeNull();
        expect(data.volume).toBeNull();

        vi.unstubAllGlobals();
    });

    it('reports a null pipeline — never zeroes — when the store cannot answer', async () => {
        // Zeroed tiles read as "nothing is queued, all is well", which is the
        // most misleading thing this screen could say during an outage.
        asAdmin();
        vi.mocked(replyAppEnrichmentService.countPipeline).mockRejectedValue(
            new Error('store unavailable'),
        );

        const res = await app().request('/api/v1/admin/overview', {
            headers: asUser('u-admin'),
        });

        expect(res.status).toBe(200);
        expect((await res.json()).data.pipeline).toBeNull();
    });
});

// ===========================================================================
// Ops and Audit
// ===========================================================================

const SWEEP_RESULT = {
    examined: 4,
    scored: 2,
    alreadyComplete: 0,
    stillPending: 1,
    unavailable: 1,
    errors: 0,
    notConfigured: 0,
    gated: 0,
    durationMs: 812,
};

const ZERO_STAGE = { pending: 0, ready: 0, failed: 0, skipped: 0 };
const PROCESSING_HEALTH = {
    asOf: '2026-12-09T12:00:00.000Z',
    windowStart: '2026-12-02T12:00:00.000Z',
    stages: {
        transcribe: { ...ZERO_STAGE, ready: 12 },
        denoise: { ...ZERO_STAGE, ready: 9, failed: 1 },
        trim: ZERO_STAGE,
        waveform: ZERO_STAGE,
        assess: ZERO_STAGE,
    },
    stuck: { count: 0, items: [] },
    failed: {
        count: 1,
        items: [
            {
                id: '3mabc123',
                kind: 'reply' as const,
                createdAt: '2026-12-08T10:00:00.000Z',
                updatedAt: '2026-12-08T10:01:00.000Z',
                stages: { denoise: 'failed' as const, transcribe: 'ready' as const },
                errors: [
                    { stage: 'denoise' as const, message: 'Audio duration (412s) exceeds Voice Isolation limit (300s)', at: '2026-12-08T10:01:00.000Z' },
                ],
            },
        ],
    },
    stuckAfterMinutes: 30,
};

function asAdminSession() {
    vi.mocked(sessionVerifier.verifyToken).mockResolvedValue({
        uid: 'u-admin',
        audience: 'creator',
        did: ADMIN_DID,
    });
}

function post(path: string, body: unknown) {
    return app().request(`/api/v1/admin${path}`, jsonRequest('POST', body, asUser('u-admin')));
}

describe('POST /api/v1/admin/ops/enrichment-sweep', () => {
    it('writes the audit row, runs the sweep, then records its counts', async () => {
        asAdminSession();
        vi.mocked(beginAdminAudit).mockResolvedValue('41');
        vi.mocked(runEnrichmentSweep).mockResolvedValue(SWEEP_RESULT);

        const res = await post('/ops/enrichment-sweep', { reason: 'stuck tile', limit: 20 });

        expect(res.status).toBe(200);
        expect((await res.json()).data).toEqual(SWEEP_RESULT);
        expect(beginAdminAudit).toHaveBeenCalledWith(
            expect.objectContaining({
                actorDid: ADMIN_DID,
                action: 'ops.sweep',
                targetType: 'system',
                reason: 'stuck tile',
                params: { limit: 20 },
            }),
        );
        expect(runEnrichmentSweep).toHaveBeenCalledWith({ limit: 20 });
        expect(completeAdminAudit).toHaveBeenCalledWith('41', SWEEP_RESULT);
        // Order is the contract: the row exists before the action runs.
        expect(vi.mocked(beginAdminAudit).mock.invocationCallOrder[0]).toBeLessThan(
            vi.mocked(runEnrichmentSweep).mock.invocationCallOrder[0]!,
        );
    });

    it('refuses the action when the audit write fails', async () => {
        asAdminSession();
        vi.mocked(beginAdminAudit).mockRejectedValue(new Error('database down'));

        const res = await post('/ops/enrichment-sweep', { reason: 'stuck tile' });

        expect(res.status).toBe(503);
        expect((await res.json()).error.code).toBe('AUDIT_UNAVAILABLE');
        expect(runEnrichmentSweep).not.toHaveBeenCalled();
    });

    it('requires a reason', async () => {
        asAdminSession();

        for (const body of [{}, { reason: '' }, { reason: '   ' }]) {
            const res = await post('/ops/enrichment-sweep', body);
            expect(res.status).toBe(400);
        }
        expect(beginAdminAudit).not.toHaveBeenCalled();
        expect(runEnrichmentSweep).not.toHaveBeenCalled();
    });

    it('still answers with the counts when only the outcome write fails', async () => {
        // The sweep has already happened; reporting it as failed would be a lie
        // the operator acts on. The row stays with a null result instead.
        asAdminSession();
        vi.mocked(beginAdminAudit).mockResolvedValue('42');
        vi.mocked(runEnrichmentSweep).mockResolvedValue(SWEEP_RESULT);
        vi.mocked(completeAdminAudit).mockRejectedValue(new Error('database blip'));

        const res = await post('/ops/enrichment-sweep', { reason: 'stuck tile' });

        expect(res.status).toBe(200);
    });

    it('records the error as the outcome when the sweep throws', async () => {
        asAdminSession();
        vi.mocked(beginAdminAudit).mockResolvedValue('43');
        vi.mocked(runEnrichmentSweep).mockRejectedValue(new Error('query failed'));

        const res = await post('/ops/enrichment-sweep', { reason: 'stuck tile' });

        expect(res.status).toBe(500);
        expect(completeAdminAudit).toHaveBeenCalledWith('43', { error: 'query failed' });
    });
});

describe('POST /api/v1/admin/ops/replies/:postId/reenrich', () => {
    it('re-runs one reply under an audit row', async () => {
        asAdminSession();
        vi.mocked(replyAppEnrichmentService.get).mockResolvedValue({
            id: 'p-1',
            aiStatus: 'pending',
        });
        vi.mocked(beginAdminAudit).mockResolvedValue('50');
        vi.mocked(runReplyEnrichment).mockResolvedValue({ status: 'scored' });

        const res = await post('/ops/replies/p-1/reenrich', { reason: 'creator asked', force: true });

        expect(res.status).toBe(200);
        expect((await res.json()).data).toEqual({ status: 'scored' });
        expect(runReplyEnrichment).toHaveBeenCalledWith('p-1', { force: true });
        expect(beginAdminAudit).toHaveBeenCalledWith(
            expect.objectContaining({
                action: 'ops.reenrich',
                targetType: 'post',
                targetId: 'p-1',
                params: { force: true, previousStatus: 'pending' },
            }),
        );
        expect(completeAdminAudit).toHaveBeenCalledWith('50', { status: 'scored' });
    });

    it('404s — and audits nothing — for a post with no enrichment record', async () => {
        asAdminSession();
        vi.mocked(replyAppEnrichmentService.get).mockResolvedValue(null);

        const res = await post('/ops/replies/p-unknown/reenrich', { reason: 'x' });

        expect(res.status).toBe(404);
        expect(beginAdminAudit).not.toHaveBeenCalled();
        expect(runReplyEnrichment).not.toHaveBeenCalled();
    });

    it('rejects a malformed post id before touching anything', async () => {
        asAdminSession();

        const res = await post(`/ops/replies/${encodeURIComponent('a b')}/reenrich`, { reason: 'x' });

        expect(res.status).toBe(400);
        expect(replyAppEnrichmentService.get).not.toHaveBeenCalled();
    });
});

describe('GET /api/v1/admin/ops/replies', () => {
    it('lists the replies behind a tile', async () => {
        asAdminSession();
        vi.mocked(replyAppEnrichmentService.listByAiStatus).mockResolvedValue([
            {
                id: 'p-9',
                aiStatus: 'error',
                aiError: 'Antiphony transcription failed',
                aiAttemptedAt: new Date('2026-09-26T10:00:00Z'),
            },
        ]);

        const res = await app().request('/api/v1/admin/ops/replies?status=error', {
            headers: asUser('u-admin'),
        });

        expect(res.status).toBe(200);
        expect((await res.json()).data).toEqual({
            status: 'error',
            items: [
                {
                    postId: 'p-9',
                    aiStatus: 'error',
                    aiError: 'Antiphony transcription failed',
                    aiAttemptedAt: '2026-09-26T10:00:00.000Z',
                },
            ],
        });
        expect(replyAppEnrichmentService.listByAiStatus).toHaveBeenCalledWith('error', 50);
    });

    it('rejects a status it does not list', async () => {
        asAdminSession();
        const res = await app().request('/api/v1/admin/ops/replies?status=complete', {
            headers: asUser('u-admin'),
        });
        expect(res.status).toBe(400);
    });
});

describe('GET /api/v1/admin/audit', () => {
    it('returns a page and passes the cursor through', async () => {
        asAdminSession();
        vi.mocked(listAdminAudit).mockResolvedValue({ items: [], nextCursor: null });

        const res = await app().request('/api/v1/admin/audit?cursor=120', {
            headers: asUser('u-admin'),
        });

        expect(res.status).toBe(200);
        expect(listAdminAudit).toHaveBeenCalledWith({ cursor: '120', limit: 50 });
    });

    it('rejects a cursor that is not an id', async () => {
        asAdminSession();
        const res = await app().request("/api/v1/admin/audit?cursor=1'--", {
            headers: asUser('u-admin'),
        });
        expect(res.status).toBe(400);
        expect(listAdminAudit).not.toHaveBeenCalled();
    });
});

// ===========================================================================
// Users
// ===========================================================================

function get(path: string) {
    return app().request(`/api/v1/admin${path}`, { headers: asUser('u-admin') });
}

describe('GET /api/v1/admin/users', () => {
    it('reports how the query was read and masks phone numbers', async () => {
        asAdminSession();
        vi.mocked(searchAdminUsers).mockResolvedValue([USER_ROW]);

        const res = await get('/users?q=%2B15555550101');

        expect(res.status).toBe(200);
        const { data } = await res.json();
        expect(data.mode).toBe('phone');
        expect(data.items[0]).toMatchObject({ uid: 'u-target', maskedPhone: '···0101' });
        // The full number never leaves the BFF on this surface (§ 10).
        expect(JSON.stringify(data)).not.toContain('5555550101');
        expect(searchAdminUsers).toHaveBeenCalledWith('+15555550101', 25);
    });
});

describe('GET /api/v1/admin/users/:uid', () => {
    function arrangeSources() {
        vi.mocked(getAdminUser).mockResolvedValue(USER_ROW);
        vi.mocked(listAdminUserOrgs).mockResolvedValue([
            { org_id: 'o-1', name: 'Vox Pop', slug: 'voxpop', role: 'owner', joined_at: new Date('2026-08-02T00:00:00Z') },
        ]);
        vi.mocked(connectorConfigService.getConfig).mockResolvedValue(
            makeConnectorConfig({ ownerId: 'u-target', enabled: true, status: { state: 'active' } }),
        );
        vi.mocked(hasSipEnrichment).mockResolvedValue(true);
        vi.mocked(getVoicemailRouting).mockResolvedValue({ defaultPromptId: 'p-1', extensions: { '1': 'p-2' } });
        vi.mocked(screeningService.listRules).mockResolvedValue([
            makeScreeningRule({ id: 'rule-1', ownerId: 'u-target' }),
            makeScreeningRule({ id: 'rule-2', ownerId: 'u-target' }),
        ]);
    }

    it('composes every section', async () => {
        asAdminSession();
        arrangeSources();
        vi.mocked(listAntiphonyPosts).mockResolvedValue(
            antiphonyOk({
                items: [
                    makeAntiphonyPost({
                        id: 'p-1',
                        authorId: 'u-target',
                        record: { text: 'hello', title: 'First', createdAt: '2026-09-01T00:00:00.000Z' },
                        viewer: {},
                    }),
                ],
                nextCursor: null,
            }),
        );

        const res = await get('/users/u-target');

        expect(res.status).toBe(200);
        const { data } = await res.json();
        expect(data.identity).toMatchObject({ uid: 'u-target', maskedPhone: '···0101', tierSource: 'manual' });
        expect(data.orgs).toEqual([
            { orgId: 'o-1', name: 'Vox Pop', slug: 'voxpop', role: 'owner', joinedAt: '2026-08-02T00:00:00.000Z' },
        ]);
        expect(data.telephony).toMatchObject({ connectorState: 'active', hasSip: true, extensionCount: 1 });
        expect(data.screeningRuleCount).toBe(2);
        expect(data.prompts).toMatchObject([{ postId: 'p-1', title: 'First', text: 'hello' }]);
        expect(listAntiphonyPosts).toHaveBeenCalledWith(
            null,
            expect.objectContaining({ kind: 'prompt' }),
            { actingActor: 'u-target' },
        );
    });

    it('marks one section unavailable rather than failing the page', async () => {
        asAdminSession();
        arrangeSources();
        vi.mocked(listAntiphonyPosts).mockResolvedValue(antiphonyError(503));
        vi.mocked(screeningService.listRules).mockRejectedValue(new Error('db blip'));

        const res = await get('/users/u-target');

        expect(res.status).toBe(200);
        const { data } = await res.json();
        expect(data.prompts).toBeNull();
        expect(data.screeningRuleCount).toBeNull();
        expect(data.orgs).not.toBeNull();
    });

    it('404s for an unknown uid, without asserting it upstream', async () => {
        asAdminSession();
        vi.mocked(getAdminUser).mockResolvedValue(null);

        const res = await get('/users/u-nobody');

        expect(res.status).toBe(404);
        expect(listAntiphonyPosts).not.toHaveBeenCalled();
    });
});

describe('POST /api/v1/admin/users/:uid/disable', () => {
    it('audits first, then disables and reports the sessions revoked', async () => {
        asAdminSession();
        vi.mocked(getAdminUser).mockResolvedValue(USER_ROW);
        vi.mocked(beginAdminAudit).mockResolvedValue('60');
        vi.mocked(setUserDisabled).mockResolvedValue(true);

        const res = await post('/users/u-target/disable', { disabled: true, reason: 'spam calls' });

        expect(res.status).toBe(200);
        expect((await res.json()).data).toEqual({
            status: 'disabled',
            changed: true,
            sessionsRevoked: true,
        });
        expect(beginAdminAudit).toHaveBeenCalledWith(
            expect.objectContaining({
                actorDid: ADMIN_DID,
                action: 'user.disable',
                targetType: 'user',
                targetId: 'u-target',
                reason: 'spam calls',
                params: { previousStatus: 'active' },
            }),
        );
        expect(setUserDisabled).toHaveBeenCalledWith('u-target', true);
        expect(vi.mocked(beginAdminAudit).mock.invocationCallOrder[0]).toBeLessThan(
            vi.mocked(setUserDisabled).mock.invocationCallOrder[0]!,
        );
    });

    it('re-enables under its own audit verb', async () => {
        asAdminSession();
        vi.mocked(getAdminUser).mockResolvedValue({ ...USER_ROW, status: 'disabled' });
        vi.mocked(beginAdminAudit).mockResolvedValue('61');
        vi.mocked(setUserDisabled).mockResolvedValue(true);

        const res = await post('/users/u-target/disable', { disabled: false, reason: 'appeal upheld' });

        expect(res.status).toBe(200);
        expect((await res.json()).data).toEqual({
            status: 'active',
            changed: true,
            sessionsRevoked: false,
        });
        expect(beginAdminAudit).toHaveBeenCalledWith(
            expect.objectContaining({ action: 'user.enable', params: { previousStatus: 'disabled' } }),
        );
    });

    it('refuses without a reason, before touching anything', async () => {
        asAdminSession();
        const res = await post('/users/u-target/disable', { disabled: true, reason: ' ' });
        expect(res.status).toBe(400);
        expect(beginAdminAudit).not.toHaveBeenCalled();
        expect(setUserDisabled).not.toHaveBeenCalled();
    });

    it('will not let an operator disable their own account', async () => {
        asAdminSession();
        const res = await post('/users/u-admin/disable', { disabled: true, reason: 'oops' });
        expect(res.status).toBe(400);
        expect((await res.json()).error.code).toBe('SELF_DISABLE');
        expect(setUserDisabled).not.toHaveBeenCalled();
    });

    it('answers 404 for an unknown uid and 409 for a deactivated account', async () => {
        asAdminSession();
        vi.mocked(getAdminUser).mockResolvedValueOnce(null);
        expect((await post('/users/u-nobody/disable', { disabled: true, reason: 'x' })).status).toBe(404);

        vi.mocked(getAdminUser).mockResolvedValueOnce({ ...USER_ROW, status: 'deactivated' });
        expect((await post('/users/u-target/disable', { disabled: true, reason: 'x' })).status).toBe(409);
        expect(beginAdminAudit).not.toHaveBeenCalled();
    });

    it('does not disable when the audit write fails', async () => {
        asAdminSession();
        vi.mocked(getAdminUser).mockResolvedValue(USER_ROW);
        vi.mocked(beginAdminAudit).mockRejectedValue(new Error('database down'));

        const res = await post('/users/u-target/disable', { disabled: true, reason: 'spam' });

        expect(res.status).toBe(503);
        expect(setUserDisabled).not.toHaveBeenCalled();
    });
});


describe('POST /api/v1/admin/users/:uid/erase', () => {
    const REPORT = {
        auditId: '70',
        deletedPosts: 3,
        deletedPrompts: 1,
        keptReplies: 0,
        spaces: { deleted: 1, absent: 0, keptNonEmpty: 0 },
        avatarsDeleted: 1,
        pendingHostDeletes: 0,
        privatePromptsDeleted: 0,
        rows: { users: 1 },
    };

    function eraseReady() {
        asAdminSession();
        vi.mocked(getAdminUser).mockResolvedValue(USER_ROW);
        vi.mocked(getDedicatedNumber).mockResolvedValue(null);
    }

    it("erases with the operator's DID and reason once the handle is confirmed", async () => {
        eraseReady();
        vi.mocked(eraseAccount).mockResolvedValue(REPORT);

        const res = await post('/users/u-target/erase', { confirm: '@Brad', reason: 'pre-beta test account' });

        expect(res.status).toBe(200);
        expect((await res.json()).data).toEqual(REPORT);
        expect(eraseAccount).toHaveBeenCalledWith(
            expect.objectContaining({ uid: 'u-target', operatorDid: ADMIN_DID, reason: 'pre-beta test account' }),
        );
    });

    it('takes the uid as confirmation for an account without a handle', async () => {
        eraseReady();
        vi.mocked(getAdminUser).mockResolvedValue({ ...USER_ROW, handle: null });
        vi.mocked(eraseAccount).mockResolvedValue(REPORT);

        expect((await post('/users/u-target/erase', { confirm: 'brad', reason: 'x' })).status).toBe(400);
        expect((await post('/users/u-target/erase', { confirm: 'u-target', reason: 'x' })).status).toBe(200);
    });

    it('refuses a confirmation that does not match, before erasing anything', async () => {
        eraseReady();
        const res = await post('/users/u-target/erase', { confirm: 'someone-else', reason: 'x' });
        expect(res.status).toBe(400);
        expect((await res.json()).error.code).toBe('CONFIRM_MISMATCH');
        expect(eraseAccount).not.toHaveBeenCalled();
    });

    it('refuses without a reason', async () => {
        eraseReady();
        expect((await post('/users/u-target/erase', { confirm: 'brad', reason: ' ' })).status).toBe(400);
        expect(eraseAccount).not.toHaveBeenCalled();
    });

    it("will not erase the operator's own account or another operator's", async () => {
        eraseReady();
        const self = await post('/users/u-admin/erase', { confirm: 'u-admin', reason: 'x' });
        expect(self.status).toBe(400);
        expect((await self.json()).error.code).toBe('SELF_ERASE');

        vi.mocked(getAdminUser).mockResolvedValue({ ...USER_ROW, bluesky_did: 'did:plc:secondstaff0000000000000' });
        const staff = await post('/users/u-target/erase', { confirm: 'brad', reason: 'x' });
        expect(staff.status).toBe(409);
        expect((await staff.json()).error.code).toBe('ADMIN_ACCOUNT');
        expect(eraseAccount).not.toHaveBeenCalled();
    });

    it('refuses an account that still holds a dedicated number', async () => {
        eraseReady();
        vi.mocked(getDedicatedNumber).mockResolvedValue('+15555550199');
        const res = await post('/users/u-target/erase', { confirm: 'brad', reason: 'x' });
        expect(res.status).toBe(409);
        expect((await res.json()).error.code).toBe('DEDICATED_NUMBER');
        expect(eraseAccount).not.toHaveBeenCalled();
    });

    it('answers 404 for an unknown uid', async () => {
        eraseReady();
        vi.mocked(getAdminUser).mockResolvedValue(null);
        expect((await post('/users/u-nobody/erase', { confirm: 'u-nobody', reason: 'x' })).status).toBe(404);
    });

    it('reports a run that stopped partway as incomplete, to be run again', async () => {
        eraseReady();
        vi.mocked(eraseAccount).mockRejectedValue(
            new ErasureIncompleteError('erase page failed with status 503 after 5 attempt(s)', '71'),
        );
        const res = await post('/users/u-target/erase', { confirm: 'brad', reason: 'x' });
        expect(res.status).toBe(502);
        expect((await res.json()).error.code).toBe('ERASURE_INCOMPLETE');
    });
});

describe('GET /api/v1/admin/content', () => {
    it('lists hidden prompts by default, from app state alone', async () => {
        asAdminSession();
        vi.mocked(listPromptStates).mockResolvedValue([
            {
                postId: 'p-1',
                replyCount: 3,
                lastReplyAt: new Date('2026-09-20T00:00:00Z'),
                status: 'live',
                hiddenAt: new Date('2026-09-25T00:00:00Z'),
                hiddenReason: 'spam',
                hiddenBy: ADMIN_DID,
                viewCount: 12,
                listenCount: null,
                updatedAt: new Date('2026-09-25T00:00:00Z'),
            },
        ]);

        const res = await app().request('/api/v1/admin/content', { headers: asUser('u-admin') });

        expect(res.status).toBe(200);
        const { data } = await res.json();
        expect(listPromptStates).toHaveBeenCalledWith('hidden', 50);
        expect(data.items[0]).toEqual({
            postId: 'p-1',
            replyCount: 3,
            lastReplyAt: '2026-09-20T00:00:00.000Z',
            status: 'live',
            hidden: { hiddenAt: '2026-09-25T00:00:00.000Z', reason: 'spam', by: ADMIN_DID },
            viewCount: 12,
            listenCount: null,
            lastActivityAt: '2026-09-25T00:00:00.000Z',
        });
        expect(getAntiphonyPost).not.toHaveBeenCalled();
        expect(listAntiphonyPosts).not.toHaveBeenCalled();
    });

    it('rejects an unknown filter', async () => {
        asAdminSession();
        const res = await app().request('/api/v1/admin/content?filter=all', {
            headers: asUser('u-admin'),
        });
        expect(res.status).toBe(400);
    });
});

describe('GET /api/v1/admin/content/:postId', () => {
    it('joins the canonical record to the app state', async () => {
        asAdminSession();
        vi.mocked(getAntiphonyPost).mockResolvedValue(antiphonyOk(PROMPT_POST));
        vi.mocked(getPromptStateRow).mockResolvedValue(null);
        vi.mocked(loadUserProfiles).mockResolvedValue(profileMap());

        const res = await app().request('/api/v1/admin/content/p-target', {
            headers: asUser('u-admin'),
        });

        expect(res.status).toBe(200);
        expect((await res.json()).data).toMatchObject({
            postId: 'p-target',
            authorId: 'u-target',
            title: 'Episode 12',
            text: 'what did you think?',
            replyCount: 0,
            hidden: null,
        });
    });

    it('answers 404 for a reply and 502 when Antiphony is down', async () => {
        asAdminSession();
        vi.mocked(getAntiphonyPost).mockResolvedValueOnce(
            antiphonyOk({ ...PROMPT_POST, kind: 'reply' as const }),
        );
        const headers = asUser('u-admin');
        expect((await app().request('/api/v1/admin/content/p-target', { headers })).status).toBe(404);

        vi.mocked(getAntiphonyPost).mockResolvedValueOnce(antiphonyError(503));
        expect((await app().request('/api/v1/admin/content/p-target', { headers })).status).toBe(502);
    });
});

describe('POST /api/v1/admin/content/:postId/visibility', () => {
    it('audits first, then hides, recording who and why', async () => {
        asAdminSession();
        vi.mocked(getAntiphonyPost).mockResolvedValue(antiphonyOk(PROMPT_POST));
        vi.mocked(beginAdminAudit).mockResolvedValue('70');

        const res = await post('/content/p-target/visibility', { hidden: true, reason: 'impersonation' });

        expect(res.status).toBe(200);
        expect((await res.json()).data).toEqual({ postId: 'p-target', hidden: true });
        expect(beginAdminAudit).toHaveBeenCalledWith(
            expect.objectContaining({
                action: 'content.hide',
                targetType: 'post',
                targetId: 'p-target',
                reason: 'impersonation',
                params: { authorId: 'u-target' },
            }),
        );
        expect(setPromptModeration).toHaveBeenCalledWith('p-target', {
            hidden: true,
            reason: 'impersonation',
            by: ADMIN_DID,
        });
        expect(vi.mocked(beginAdminAudit).mock.invocationCallOrder[0]).toBeLessThan(
            vi.mocked(setPromptModeration).mock.invocationCallOrder[0]!,
        );
    });

    it('unhides under its own audit verb', async () => {
        asAdminSession();
        vi.mocked(getAntiphonyPost).mockResolvedValue(antiphonyOk(PROMPT_POST));
        vi.mocked(beginAdminAudit).mockResolvedValue('71');

        const res = await post('/content/p-target/visibility', { hidden: false, reason: 'appeal upheld' });

        expect(res.status).toBe(200);
        expect(beginAdminAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'content.unhide' }));
        expect(setPromptModeration).toHaveBeenCalledWith('p-target', { hidden: false });
    });

    it('changes nothing when the post is not a prompt, or Antiphony is down', async () => {
        asAdminSession();
        vi.mocked(getAntiphonyPost).mockResolvedValueOnce(antiphonyError(404));
        expect((await post('/content/p-target/visibility', { hidden: true, reason: 'x' })).status).toBe(404);

        vi.mocked(getAntiphonyPost).mockResolvedValueOnce(antiphonyError(503));
        expect((await post('/content/p-target/visibility', { hidden: true, reason: 'x' })).status).toBe(502);

        expect(beginAdminAudit).not.toHaveBeenCalled();
        expect(setPromptModeration).not.toHaveBeenCalled();
    });

    it('requires a reason', async () => {
        asAdminSession();
        expect((await post('/content/p-target/visibility', { hidden: true })).status).toBe(400);
        expect(getAntiphonyPost).not.toHaveBeenCalled();
    });
});

// ===========================================================================
// Reports (docs/moderation.md)
// ===========================================================================

describe('GET /api/v1/admin/reports', () => {
    it('lists the open queue with timestamps as ISO strings', async () => {
        asAdminSession();
        vi.mocked(listOpenReportGroups).mockResolvedValue([
            {
                subjectType: 'prompt',
                subjectId: 'p-target',
                openCount: 3,
                reasons: { spam: 2, rude: 1 },
                firstReportedAt: new Date('2026-12-01T00:00:00Z'),
                lastReportedAt: new Date('2026-12-02T00:00:00Z'),
                details: ['buy followers here'],
                hidden: null,
                privateAuthorUid: null,
            },
        ]);

        const res = await get('/reports');

        expect(res.status).toBe(200);
        expect((await res.json()).data).toEqual({
            items: [
                {
                    subjectType: 'prompt',
                    subjectId: 'p-target',
                    openCount: 3,
                    reasons: { spam: 2, rude: 1 },
                    firstReportedAt: '2026-12-01T00:00:00.000Z',
                    lastReportedAt: '2026-12-02T00:00:00.000Z',
                    details: ['buy followers here'],
                    hidden: null,
                    privateAuthorUid: null,
                },
            ],
            nextCursor: null,
        });
        expect(listOpenReportGroups).toHaveBeenCalledWith(50);
    });
});

describe('POST /api/v1/admin/reports/:subjectType/:subjectId/resolve', () => {
    const resolve = (body: unknown, subject = 'prompt/p-target') => post(`/reports/${subject}/resolve`, body);

    it('hide: audits, takes the prompt down, then closes its reports', async () => {
        asAdminSession();
        vi.mocked(getAntiphonyPost).mockResolvedValue(antiphonyOk(PROMPT_POST));
        vi.mocked(beginAdminAudit).mockResolvedValue('80');
        vi.mocked(resolveContentReports).mockResolvedValue(3);

        const res = await resolve({ action: 'hide', reason: 'spam wave' });

        expect(res.status).toBe(200);
        expect((await res.json()).data).toEqual({
            subjectType: 'prompt',
            subjectId: 'p-target',
            action: 'hide',
            resolved: 3,
        });
        expect(beginAdminAudit).toHaveBeenCalledWith(
            expect.objectContaining({
                action: 'report.hide',
                targetType: 'post',
                targetId: 'p-target',
                reason: 'spam wave',
                params: { authorId: 'u-target' },
            }),
        );
        expect(setPromptModeration).toHaveBeenCalledWith('p-target', {
            hidden: true,
            reason: 'spam wave',
            by: ADMIN_DID,
        });
        expect(resolveContentReports).toHaveBeenCalledWith('prompt', 'p-target', 'hide', ADMIN_DID);
        expect(vi.mocked(beginAdminAudit).mock.invocationCallOrder[0]).toBeLessThan(
            vi.mocked(setPromptModeration).mock.invocationCallOrder[0]!,
        );
    });

    it('dismiss: closes the reports and leaves the prompt alone, without reading Antiphony', async () => {
        asAdminSession();
        vi.mocked(beginAdminAudit).mockResolvedValue('81');
        vi.mocked(resolveContentReports).mockResolvedValue(1);

        const res = await resolve({ action: 'dismiss', reason: 'satire, not harassment' });

        expect(res.status).toBe(200);
        expect(beginAdminAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'report.dismiss' }));
        expect(setPromptModeration).not.toHaveBeenCalled();
        expect(getAntiphonyPost).not.toHaveBeenCalled();
        expect(resolveContentReports).toHaveBeenCalledWith('prompt', 'p-target', 'dismiss', ADMIN_DID);
    });

    it('says resolved: 0 when someone else already handled it', async () => {
        asAdminSession();
        vi.mocked(beginAdminAudit).mockResolvedValue('82');
        vi.mocked(resolveContentReports).mockResolvedValue(0);

        const res = await resolve({ action: 'dismiss', reason: 'dupe' });

        expect(res.status).toBe(200);
        expect((await res.json()).data.resolved).toBe(0);
    });

    it('hide changes nothing when the prompt is gone or Antiphony is down', async () => {
        asAdminSession();
        vi.mocked(getAntiphonyPost).mockResolvedValueOnce(antiphonyError(404));
        expect((await resolve({ action: 'hide', reason: 'x' })).status).toBe(404);

        vi.mocked(getAntiphonyPost).mockResolvedValueOnce(antiphonyError(503));
        expect((await resolve({ action: 'hide', reason: 'x' })).status).toBe(502);

        expect(beginAdminAudit).not.toHaveBeenCalled();
        expect(setPromptModeration).not.toHaveBeenCalled();
        expect(resolveContentReports).not.toHaveBeenCalled();
    });

    it.each([
        ['no reason', { action: 'hide' }, 'prompt/p-target'],
        ['an unknown action', { action: 'delete', reason: 'x' }, 'prompt/p-target'],
        ['an unknown subject type', { action: 'dismiss', reason: 'x' }, 'reply/p-target'],
    ])('400s on %s', async (_label, body, subject) => {
        asAdminSession();

        expect((await resolve(body, subject)).status).toBe(400);
        expect(beginAdminAudit).not.toHaveBeenCalled();
        expect(resolveContentReports).not.toHaveBeenCalled();
    });
});

// ===========================================================================
// Processing health (Antiphony's audio pipeline)
// ===========================================================================

describe('GET /api/v1/admin/ops/processing', () => {
    it('passes Antiphony\'s answer through', async () => {
        asAdminSession();
        vi.mocked(getProcessingHealth).mockResolvedValue({ ok: true, data: PROCESSING_HEALTH });

        const res = await app().request('/api/v1/admin/ops/processing', { headers: asUser('u-admin') });

        expect(res.status).toBe(200);
        expect((await res.json()).data).toEqual({ health: PROCESSING_HEALTH });
    });

    it('still answers, with no health and the reason, when Antiphony cannot', async () => {
        asAdminSession();
        vi.mocked(getProcessingHealth).mockResolvedValue({
            ok: false,
            status: 502,
            message: 'Processing health is unavailable: Antiphony timed out',
        });

        const res = await app().request('/api/v1/admin/ops/processing', { headers: asUser('u-admin') });

        expect(res.status).toBe(200);
        expect((await res.json()).data).toEqual({
            health: null,
            unavailableReason: 'Processing health is unavailable: Antiphony timed out',
        });
    });
});

describe('POST /api/v1/admin/ops/processing/:postId/redrive', () => {
    it('redrives under an audit row, recording whether failed stages were retried', async () => {
        asAdminSession();
        vi.mocked(beginAdminAudit).mockResolvedValue('61');
        vi.mocked(redriveProcessing).mockResolvedValue({
            ok: true,
            data: { dispatched: true, stages: { denoise: 'pending', transcribe: 'pending' } },
        });

        const res = await post('/ops/processing/3mabc123/redrive', { reason: 'stuck voicemail', retryFailed: true });

        expect(res.status).toBe(200);
        expect((await res.json()).data).toEqual({
            dispatched: true,
            stages: { denoise: 'pending', transcribe: 'pending' },
        });
        expect(beginAdminAudit).toHaveBeenCalledWith(
            expect.objectContaining({
                actorDid: ADMIN_DID,
                action: 'ops.redrive',
                targetType: 'post',
                targetId: '3mabc123',
                reason: 'stuck voicemail',
                params: { retryFailed: true },
            }),
        );
        expect(redriveProcessing).toHaveBeenCalledWith(expect.anything(), '3mabc123', true);
        expect(vi.mocked(beginAdminAudit).mock.invocationCallOrder[0]).toBeLessThan(
            vi.mocked(redriveProcessing).mock.invocationCallOrder[0]!,
        );
    });

    it('does not retry failed stages unless asked', async () => {
        asAdminSession();
        vi.mocked(beginAdminAudit).mockResolvedValue('62');
        vi.mocked(redriveProcessing).mockResolvedValue({
            ok: true,
            data: { dispatched: false, stages: { denoise: 'failed' } },
        });

        await post('/ops/processing/3mabc123/redrive', { reason: 'look again' });

        expect(redriveProcessing).toHaveBeenCalledWith(expect.anything(), '3mabc123', false);
    });

    it('records an upstream refusal as the outcome and passes a 404 through', async () => {
        asAdminSession();
        vi.mocked(beginAdminAudit).mockResolvedValue('63');
        vi.mocked(redriveProcessing).mockResolvedValue({
            ok: false,
            status: 404,
            message: 'Redrive failed: RecordNotFound (Post not found: nope)',
        });

        const res = await post('/ops/processing/nope/redrive', { reason: 'typo check' });

        expect(res.status).toBe(404);
        expect((await res.json()).error.message).toBe('Redrive failed: RecordNotFound (Post not found: nope)');
        expect(completeAdminAudit).toHaveBeenCalledWith(
            '63',
            expect.objectContaining({ ok: false, status: 404 }),
        );
    });

    it('requires a reason and a well-formed id, before any audit or upstream call', async () => {
        asAdminSession();

        expect((await post('/ops/processing/3mabc123/redrive', {})).status).toBe(400);
        expect((await post('/ops/processing/bad%20id/redrive', { reason: 'x' })).status).toBe(400);
        expect(beginAdminAudit).not.toHaveBeenCalled();
        expect(redriveProcessing).not.toHaveBeenCalled();
    });

    it('refuses when the audit log is unavailable', async () => {
        asAdminSession();
        vi.mocked(beginAdminAudit).mockRejectedValue(new Error('database down'));

        const res = await post('/ops/processing/3mabc123/redrive', { reason: 'stuck' });

        expect(res.status).toBe(503);
        expect(redriveProcessing).not.toHaveBeenCalled();
    });
});

