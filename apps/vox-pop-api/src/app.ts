import { OpenAPIHono } from '@hono/zod-openapi';
import { cors } from 'hono/cors';
import { requestId } from './middleware/request-id.js';
import { errorHandler } from './middleware/error-handler.js';
import { envelopeValidationHook } from './lib/openapi-envelopes.js';
import { DOCS_HTML } from './lib/docs-page.js';
import { appDidKeyHealth } from './lib/antiphony-service-auth.js';
import { piiKeysHealth } from './lib/pii-crypto.js';
import { twilioVerifyHealth } from './lib/twilio-verify.js';
import { webPushHealth } from './adapters/outbound/push/web-push.js';
import { connectorsRoute } from './adapters/inbound/rest/connectors.js';
import { connectorsSystemRoute } from './adapters/inbound/rest/connectors-system.js';
import { organizationsRoute } from './adapters/inbound/rest/organizations.js';
import { groupOAuthRoute } from './adapters/inbound/rest/group-oauth.js';
import { notificationsRoute } from './adapters/inbound/rest/notifications.js';
import { screeningRoute } from './adapters/inbound/rest/screening.js';
import { usersChannelsRoute } from './adapters/inbound/rest/users-channels.js';
import { usersActionsRoute } from './adapters/inbound/rest/users-actions.js';
import { usersMeRoute } from './adapters/inbound/rest/users-me.js';
import { usersAvatarRoute } from './adapters/inbound/rest/users-avatar.js';
import { usersApiKeysRoute } from './adapters/inbound/rest/users-api-keys.js';
import { usersInboundWebhooksRoute } from './adapters/inbound/rest/users-inbound-webhooks.js';
import { ingestWebhookRoute } from './adapters/inbound/rest/ingest-webhook.js';
import { authTokenRoute } from './adapters/inbound/rest/auth-token.js';
import { devAvatarsRoute } from './adapters/inbound/rest/dev-avatars.js';
import { usersPublicRoute } from './adapters/inbound/rest/users-public.js';
import { resolveRoute } from './adapters/inbound/rest/resolve.js';
import { reachRoute } from './adapters/inbound/rest/reach.js';
import { privatePromptsRoute } from './adapters/inbound/rest/private-prompts.js';
import { reportsRoute } from './adapters/inbound/rest/reports.js';
import { callForwardingLookupRoute } from './adapters/inbound/rest/call-forwarding-lookup.js';
import { rateLimitCheckRoute } from './adapters/inbound/rest/rate-limit-check.js';
import { audioUploadRoute } from './adapters/inbound/rest/audio-upload.js';
import { audioUploadPendingRoute } from './adapters/inbound/rest/audio-upload-pending.js';
import { promptsRoute } from './adapters/inbound/rest/prompts.js';
import { repliesRoute } from './adapters/inbound/rest/replies.js';
import { exportsRoute } from './adapters/inbound/rest/exports.js';
import { mediaRoute } from './adapters/inbound/rest/media.js';
import { repliesSystemRoute } from './adapters/inbound/rest/replies-system.js';
import { peopleRoute } from './adapters/inbound/rest/people.js';
import { systemAtprotoStateRoute } from './adapters/inbound/rest/system-atproto-state.js';
import { systemBlueskyIdentityRoute } from './adapters/inbound/rest/system-bluesky-identity.js';
import { systemAtprotoSigninRoute } from './adapters/inbound/rest/system-atproto-signin.js';
import { systemAtprotoHandoffRoute } from './adapters/inbound/rest/system-atproto-handoff.js';
import { systemAuthMintRoute } from './adapters/inbound/rest/system-auth-mint.js';
import { systemDevRoute } from './adapters/inbound/rest/system-dev.js';
import { adminRouter } from './adapters/inbound/rest/admin.js';
import { SESSION_JWKS_PATH } from '@vox-pop/shared';
import { publicJwks, sessionJwtKeyHealth } from './lib/auth/session-jwt.js';
import { systemUsersRoute } from './adapters/inbound/rest/system-users.js';
import {
    authGateMetricsRoute,
    callerVerificationRoute,
    systemCallerVerificationRoute,
} from './adapters/inbound/rest/caller-verification.js';
import { systemVoicemailRoute } from './adapters/inbound/rest/system-voicemail.js';
import { systemAudioUploadRoute } from './adapters/inbound/rest/system-audio-upload.js';
import { systemEnrichmentRoute } from './adapters/inbound/rest/system-enrichment.js';
import { systemTtlRoute } from './adapters/inbound/rest/system-ttl.js';
import { voicemailConfigRoute } from './adapters/inbound/rest/voicemail-config.js';
import { atprotoRoute } from './adapters/inbound/rest/atproto.js';
import { authOtpRouter } from './adapters/inbound/rest/auth-otp.js';
import { authAtprotoResponderRouter } from './adapters/inbound/rest/auth-atproto-responder.js';
import { authSessionRoute } from './adapters/inbound/rest/auth-session.js';
import { antiphonyWebhookRoute } from './adapters/inbound/rest/antiphony-webhook.js';
import { mcpRoute } from './adapters/inbound/mcp/index.js';
import { mcpOAuthRoute, mcpSignInHealth } from './adapters/inbound/mcp/authorize.js';

/**
 * Hono app factory for the Vox Pop BFF (`@vox-pop/api`) — the app-layer
 * composition service and single origin for `apps/web`. Owns Vox Pop app data
 * (connectors, organizations, screening, notifications, channels,
 * app-enrichment) AND calls `api.antiphony.dev` over HTTP for canonical
 * posts/audio. Plain Hono: request-id → CORS → routes → onError.
 *
 * Routes mount under `/api/v1/*`. Every app-layer route family was lifted out
 * of the old `apps/core-api` (deleted in Stream 4 E2) and apps/web is fully
 * repointed here — this is now the single API origin for every client. See
 * specs/archive/vox-pop-bff.md for the migration history.
 *
 * Exported as a factory so tests build a fresh app per test.
 */

/**
 * Parse `ALLOWED_ORIGINS` into the CORS allowlist. Falls back to localhost
 * when unset so first-run dev works; production sets it on the Cloud Run
 * service (`vox-pop-api`), not in this repo. Exported for unit tests.
 */
export function parseAllowedOrigins(raw: string | undefined = process.env.ALLOWED_ORIGINS): string[] {
    if (!raw) return ['http://localhost:9002'];
    const entries = raw.split(',').map((s) => s.trim()).filter((s) => s.length > 0);
    return entries.length > 0 ? entries : ['http://localhost:9002'];
}

/**
 * OpenAPI document metadata, shared by the served `/openapi.json` route and the
 * `emit-openapi` script that writes the committed snapshot. Kept here so the two
 * can never describe the surface differently.
 */
export const OPENAPI_INFO = {
    openapi: '3.1.0',
    info: {
        title: 'Vox Pop BFF',
        version: '0.1.0',
        description: [
            'Internal reference for the Vox Pop app API (`@vox-pop/api`) — the',
            'composition layer between the clients (web, public, embed, telephony)',
            'and the Antiphony platform.',
            '',
            '**This documents the app-facing surface only.** The system callback',
            'routes (`/api/v1/system/*`, plus `/api/v1/call-forwarding/*`) are',
            'shared-secret, service-to-service endpoints with no stability',
            'guarantee, and are deliberately excluded — they are written up in',
            '`docs/system-api.md` instead. They are plain Hono routers, so they',
            'contribute no definitions here by construction, not by a filter.',
            '',
            'Every response uses the envelope `{ success, data }` on success and',
            '`{ success, error, requestId }` on failure.',
            '',
            '**No stability promise.** This whole document is internal and may',
            'change in any release without a version bump. The versioned,',
            'partner-facing contract is `openapi.public.json`; see',
            '`docs/api-versioning.md`.',
        ].join('\n'),
    },
    /**
     * Both entries were wrong until 2026-09. Production named the Cloud Run
     * hostname, which has not served this API since the Worker cutover and no
     * longer exists; local dev explained its port by reference to a database
     * emulator that no longer exists. A "try it" button pointed
     * at a dead host is worse than no button, so keep these in step with the
     * Custom Domain and with `npm run dev:stack`.
     */
    servers: [
        { url: 'https://api.voxpop.audio', description: 'Production' },
        { url: 'http://localhost:8091', description: 'Local dev (`npm run dev:stack`)' },
    ],
    /**
     * Default-secure backstop. `createAppRoute` now writes `security` onto
     * every operation, derived from its auth middleware (`requireAuth()` →
     * bearer, `optionalAuth()` → optional bearer, none → an explicit
     * `security: []` the route must declare), so this default only matters
     * for an operation registered without the helper — and then it reads as
     * "needs auth" rather than "public", the safe direction to fail. The
     * credential-free routes are pinned in `openapi-contract.test.ts`.
     */
    security: [{ bearerAuth: [] as string[] }],
    /**
     * Tag declarations — what each group of operations is for, and the order a
     * reader meets them.
     *
     * Both halves are load-bearing, and neither is cosmetic:
     *
     * 1. **Order.** A renderer shows undeclared tags in the order it happens to
     *    encounter them while walking `paths`, which is mount order in `app()` —
     *    so the reference opened on *Connectors*, a niche control plane, while
     *    Prompts and Replies (the two objects this API exists to move) sat
     *    below the fold. Declared here, the nav follows the order below:
     *    identity first, then the core content objects, then the surfaces built
     *    on top.
     * 2. **Descriptions.** A tag with no description renders as a bare word.
     *    These say what the group is *for*, since several names are ambiguous
     *    from the outside — People is a CRM and not accounts, Channels is one
     *    read and not a management surface, Voicemail is configuration rather
     *    than recordings.
     *
     * Keep in step with the `tags:` on the route definitions. A tag used by a
     * route but missing here still renders (undeclared, unordered, at the end);
     * a tag declared here but used by nothing renders as an empty group. That
     * is the gap that let `auth` and `Auth` coexist as two nav sections, and
     * later left `API keys` and `Exports` undeclared, so
     * `openapi-contract.test.ts` now fails on either.
     */
    tags: [
        { name: 'Auth', description: 'Phone OTP sign-in and AT Protocol identity linking.' },
        { name: 'Users', description: 'The signed-in viewer, public profiles, and handle resolution.' },
        { name: 'Prompts', description: 'Creating, listing, and closing prompts — the question a creator asks.' },
        { name: 'Replies', description: "The audio answers to a prompt: the creator's inbox, triage, search, and download." },
        { name: 'Private prompts', description: 'A prompt addressed to one person, which only they and the author can play or answer.' },
        { name: 'Audio', description: 'Direct and pre-auth (anonymous embed) audio uploads.' },
        { name: 'People', description: 'Listener CRM — who replied, private notes, and identity merging. Not user accounts.' },
        { name: 'Organizations', description: 'Shared inboxes: membership, roles, and invites.' },
        { name: 'Channels', description: "Read-only summary of the viewer's inbound and outbound channels." },
        { name: 'Voicemail', description: 'Phone-voicemail configuration — the default greeting and keypad extensions.' },
        { name: 'Screening', description: "The viewer's allowlist rules for who may reach them." },
        { name: 'Connectors', description: 'Per-connector control plane: config, status, and enable/disable.' },
        { name: 'Notifications', description: 'Push device registration (Expo and Web Push).' },
        { name: 'API keys', description: 'Personal API keys for scripted access, exchanged at `POST /api/v1/auth/token`.' },
        { name: 'Inbound webhooks', description: 'Per-user provider-agnostic audio ingestion URLs and bearer tokens.' },
        { name: 'Exports', description: 'Bulk export of reply audio as a paginated manifest of download links.' },
        { name: 'Moderation', description: 'Reporting public content to the Vox Pop operators.' },
    ],
};

/** Answers holding a credential or a private recording: never kept by a browser or a proxy. */
const NO_STORE_PATHS = ['/api/v1/auth/', '/api/v1/users/me/api-keys', '/api/v1/private-prompts'];

export function app(): OpenAPIHono {
    // OpenAPIHono, not Hono: `.route()` only merges a sub-app's OpenAPI
    // definitions when the ROOT is an OpenAPIHono. It was a plain Hono until
    // 2026-07-28, which meant the ~48 fully-annotated `createRoute` definitions
    // across 11 routers were compiled and then silently discarded — no spec was
    // ever emitted. `defaultHook` mirrors what those sub-apps already set, so a
    // validation failure returns the standard error envelope.
    const a = new OpenAPIHono({ defaultHook: envelopeValidationHook });

    // Bearer auth for the app surface (the BFF-issued session JWT).
    // Declared once here; `createAppRoute` references it from each operation's
    // derived `security`, and `lib/public-openapi.ts` swaps in a caller-facing
    // description for the public document.
    a.openAPIRegistry.registerComponent('securitySchemes', 'bearerAuth', {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description:
            'BFF-issued session JWT — sent directly by clients, or the session cookie forwarded as a bearer by `serverProxy`.',
    });

    // 1. Request ID — first, so downstream middleware + the error handler can
    //    bind it to log lines.
    a.use('*', requestId());
    a.use('*', async (c, next) => {
        await next();
        c.header('X-Content-Type-Options', 'nosniff');
        c.header('Referrer-Policy', 'no-referrer');
        c.header('X-Frame-Options', 'DENY');
        if (NO_STORE_PATHS.some((prefix) => c.req.path.startsWith(prefix))) {
            c.header('Cache-Control', 'no-store');
        }
    });

    // 2. CORS — scoped to the API surface (browser-direct calls from apps/web).
    //    Full method set: the app surface has CRUD (connectors PUT/PATCH,
    //    screening DELETE) beyond the GET/POST relationships needs.
    a.use(
        '/api/v1/*',
        cors({
            origin: parseAllowedOrigins(),
            allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
            allowHeaders: ['Authorization', 'Content-Type', 'X-Request-ID', 'Idempotency-Key'],
            exposeHeaders: ['X-Request-ID'],
            credentials: true,
            maxAge: 7200,
        }),
    );

    // 3. Health + service info. No auth (probes hit these).
    a.get('/', (c) =>
        c.json({
            service: 'vox-pop-api',
            // The internal document's version — one literal, in OPENAPI_INFO.
            version: OPENAPI_INFO.info.version,
            status: 'ok',
            requestId: c.get('requestId'),
        }),
    );
    a.get('/health', async (c) =>
        c.json({
            ok: true,
            sha: process.env.COMMIT_SHA ?? 'dev',
            deployedAt: process.env.BUILD_TIME ?? null,
            // The PUBLIC half of the app-DID signing key, so a deploy can be
            // checked against https://did.voxpop.audio/.well-known/did.json.
            // See `appDidKeyHealth` for why this is the only way to catch a
            // secret that holds the wrong half of a pair.
            appDidKey: appDidKeyHealth(),
            // Whether the phone/email encryption keys load. A deploy without the
            // secrets reports `ok: false` here instead of failing sign-ins.
            piiKeys: await piiKeysHealth(),
            // Whether SESSION_JWT_PRIVATE_KEY loads (fails closed in production).
            sessionJwtKey: await sessionJwtKeyHealth(),
            // Whether TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and
            // TWILIO_VERIFY_SERVICE_SID are bound (without exposing them).
            twilioVerify: twilioVerifyHealth(),
            // Whether MCP_ATPROTO_SECRET is set (32+ characters), without it.
            // Unset, MCP sign-in answers 503.
            mcpSignIn: mcpSignInHealth(),
            // Whether VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, and VAPID_SUBJECT
            // are bound (without exposing key material).
            webPush: webPushHealth(),
        }),
    );

    // 3a. JWKS — the public half of the session-JWT signing key(s).
    //
    //     Unauthenticated and cacheable by design: this is public key material,
    //     and apps/web has to be able to fetch it before it can verify anyone.
    //     `createRemoteJWKSet` on the other side does its own in-process
    //     caching, so `max-age` here mostly matters for a cold instance.
    //
    //     NOT under /api/v1: it is not part of the app surface, and the
    //     well-known path is what makes the endpoint discoverable by anything
    //     that speaks OIDC-shaped JWKS.
    a.get(SESSION_JWKS_PATH, async (c) => {
        c.header('Cache-Control', 'public, max-age=3600, must-revalidate');
        return c.json(await publicJwks());
    });

    // 3b. The OpenAPI document, assembled from every `createRoute` definition
    //     on the mounted OpenAPIHono sub-apps. Unauthenticated on purpose: it
    //     describes endpoints that each enforce their own auth, and being able
    //     to curl it from anywhere is most of its value as an internal
    //     reference. Declared BEFORE the routes so it can't be shadowed.
    a.doc31('/openapi.json', OPENAPI_INFO);

    // 3c. Human-readable rendering of that same document. One spec, rendered —
    //     not a second copy that can drift. See `lib/docs-page.ts` for why this
    //     is a CDN shell rather than the bundled Scalar package.
    a.get('/docs', (c) => c.html(DOCS_HTML));

    // 4. Routes — mounted under /api/v1/* (A3, one family per PR).

    // Connector control plane (Plan B) — uniform per-connector config, the
    // documented user-facing /api/v1/connectors/* surface (user-auth).
    a.route('/api/v1/connectors', connectorsRoute);
    // Connector status-report (ingestion plane, system-auth) — connectors
    // report their own status here; deliberately off the user config surface.
    a.route('/api/v1/system/connectors', connectorsSystemRoute);

    // Organizations (Vox Pop app) — every route served natively. The two
    // prompt/feed-coupled reads (/{orgId}/prompts, /slug/{slug}/profile) used
    // to proxy out; see the route file for why they had to be reimplemented.
    a.route('/api/v1/organizations', organizationsRoute);
    a.route('/api/v1/group-oauth', groupOAuthRoute);

    // Notifications (Vox Pop app) — push device register/disable, per-viewer.
    // Self-contained: a small Postgres token store, no shared service.
    a.route('/api/v1/notifications', notificationsRoute);

    // Screening allowlist CRUD (`users/me/screening`) — ScreeningService (hosted).
    a.route('/api/v1/users/me/screening', screeningRoute);
    // Channels read-model (`users/me/channels`) — composes the telephony connector
    // envelope + SIP enrichment + linked Bluesky identity into one inbound/outbound
    // list. Reuses the connector-config service + the BFF user-profile read.
    a.route('/api/v1/users/me/channels', usersChannelsRoute);
    // Voicemail routing config (`users/me/voicemail`, F7 C) — the owner picks
    // which prompt an un-targeted voicemail lands on, and hands prompts keypad
    // extensions. The owner-facing half of what `system-voicemail.ts` serves to
    // an inbound channel. No settings UI yet; the API is the contract.
    a.route('/api/v1/users/me/voicemail', voicemailConfigRoute);
    // Avatar upload (`users/me/avatar`) — the browser never writes blob storage
    // directly; the bytes come through here.
    a.route('/api/v1/users/me/avatar', usersAvatarRoute);
    // Personal API keys (`users/me/api-keys`) — create/list/revoke from settings.
    // Creator-session only, so an api-audience token can never mint more keys.
    a.route('/api/v1/users/me/api-keys', usersApiKeysRoute);
    // Per-user inbound audio webhooks (`users/me/inbound-webhooks`) — manage
    // provider-agnostic audio ingestion URLs and bearer tokens.
    a.route('/api/v1/users/me/inbound-webhooks', usersInboundWebhooksRoute);
    // Provider-agnostic inbound audio webhook (`POST /api/v1/ingest/{id}`).
    // Authenticated by the per-webhook bearer token (`vpwh_…`), not a user session.
    a.route('/api/v1/ingest', ingestWebhookRoute);

    // Serves the in-memory dev avatar store. Mounted unconditionally and gated
    // inside the handler on `VOXPOP_LOCAL_DEV`, so it 404s in every deployed
    // environment — see `dev-avatars.ts` for why the check lives there rather
    // than around this line.
    a.route('/api/v1/dev-avatars', devAvatarsRoute);
    // Viewer actions (`users/switch-org`, `users/badges/read`) — active-org custom
    // claim + notification badge resets. Uses the (hosted) OrganizationService for
    // the membership check + org-claim denormalization. Mounted after the `/me/*`
    // routes; its literal paths don't collide with them.
    // Viewer profile read (`users/me`) — F5. On the authenticated critical
    // path: requireProfile() hits it on every dashboard render. Mounted
    // alongside the other literal `/users/*` paths.
    a.route('/api/v1/users', usersMeRoute);
    a.route('/api/v1/users', usersActionsRoute);
    // Public actor-identity reads (`/users/handles`, `/users/:handle`) — F7 G3,
    // Stance A. MOUNTED LAST of the `/users/*` routers: it carries the
    // `/:handle` param, so the literal routers above (`/me`, `/switch-org`,
    // `/badges/read`) must be matched first. Read natively over the BFF's
    // `handles`/`users` collections — no upstream hop.
    a.route('/api/v1/users', usersPublicRoute);

    // AT Proto disconnect (`/atproto/disconnect`, F7 H) — the only AT Proto route
    // that isn't part of the OAuth handshake, so the only one that can live off
    // apps/web's origin. Everything else in the cluster stays same-origin there.
    a.route('/api/v1/atproto', atprotoRoute);

    // Phone OTP SMS authentication (`/api/v1/auth/otp`, Twilio Verify) — server-side
    // OTP dispatch and verification for apps/public.
    a.route('/api/v1/auth/otp', authOtpRouter);
    // The AT Protocol door for the same repliers: redeems the one-time code
    // apps/web's `login-responder` callback parks, and mints the same
    // responder session `/auth/otp/verify` does.
    a.route('/api/v1/auth/atproto/responder', authAtprotoResponderRouter);
    // Refresh-token endpoints for clients that hold the token themselves —
    // apps/mobile. Authenticated by the refresh token, not by system-auth; see
    // the route's file header on why that is not the same as unauthenticated.
    a.route('/api/v1/auth/session', authSessionRoute);
    // API-key exchange (`/api/v1/auth/token`) — a personal key in, a 15-minute
    // api-audience session JWT out. The key is the authentication; see the file.
    a.route('/api/v1/auth/token', authTokenRoute);

    // Public handle resolution (`/resolve/:handle`) — F7 G3, Stance A. Resolves
    // the user half natively + composes the org half on the OrganizationService.
    a.route('/api/v1/resolve', resolveRoute);

    // Public audience-reach beacon (`specs/prompt-reach-analytics.md` phase 1).
    // Sits beside `/resolve` because it is the same kind of thing: an
    // unauthenticated route the capture surface calls on behalf of a responder
    // who has no account.
    a.route('/api/v1/reach', reachRoute);

    // Public content reports (`docs/moderation.md`). Anonymous for the same
    // reason as `/reach`: whoever can see a prompt can report it.
    a.route('/api/v1/reports', reportsRoute);

    // Private prompts to one person (`docs/decisions/private-prompts.md`).
    a.route('/api/v1/private-prompts', privatePromptsRoute);

    // Call-forwarding reverse-index (`/api/v1/call-forwarding`, system-auth) —
    // apps/telephony's SIP webhook resolves an inbound number → uid here. Uses the
    // (hosted) CallForwardingService over the connector-config collection-group.
    a.route('/api/v1/call-forwarding', callForwardingLookupRoute);
    // Sibling-service rate-limit check (`/api/v1/system/rate-limit`, system-auth) —
    // apps/web's rate-limit shim calls this instead of touching the database
    // directly. Wraps the shared checkRateLimit primitive.
    a.route('/api/v1/system/rate-limit', rateLimitCheckRoute);

    // Audio upload (F7 D) — brokers the bytes to Antiphony, which content-
    // addresses them and returns the atproto blob ref the post embed carries.
    // Must be mounted for create-prompt/create-reply to work at all: core-api's
    // equivalent returned a URL string, which Antiphony rejects.
    a.route('/api/v1/audio/upload', audioUploadRoute);
    // Anonymous staging for the embed-redirect flow (F7 D pt.2) — the off-site
    // iframe has no actor yet, so the bytes wait here until `POST /replies`
    // binds them. Mounted AFTER `/audio/upload` (more specific path first).
    a.route('/api/v1/audio/upload-pending', audioUploadPendingRoute);
    // System-auth audio upload (F7 C) — the same broker hop for a channel whose
    // caller can hold no bearer (telephony voicemail; the Android app next). The
    // channel fetches the provider bytes itself and posts them here, so provider
    // credentials — and any fetch-a-URL capability — stay out of the BFF.
    a.route('/api/v1/system/audio/upload', systemAudioUploadRoute);

    // Reply-enrichment reconciliation sweep (#8, system-auth) — Cloud Scheduler
    // posts here to re-attempt replies stuck at `aiStatus: 'pending'`. This is
    // the pipeline's guarantee: the create-seam trigger sees `pending` almost
    // every time, so without the sweep essentially nothing gets scored.
    a.route('/api/v1/system/enrichment', systemEnrichmentRoute);
    // Antiphony's signed webhooks (stage settled, post deleted, remote-post
    // events). Authenticated by the ES256 signature alone (Antiphony's #atproto key) — Antiphony holds no bearer and
    // no system token — and an accelerator only: each event re-runs the same
    // pull the create seam and the sweep above run. See the route file.
    a.route('/api/v1/webhooks/antiphony', antiphonyWebhookRoute);
    a.route('/api/v1/system/ttl', systemTtlRoute);

    // Create-prompt (F3, "write ops") — writes the root audio post to Antiphony
    // via the service-token client (F1). No Vox Pop database write in v1; see
    // prompts.ts's doc comment for the scope rationale.
    a.route('/api/v1/prompts', promptsRoute);

    // Create-reply (F3, "write ops", user-auth) — resolves parentPostId to a
    // StrongRef reply reference and writes to Antiphony. Shares
    // `createReplyOrchestrated` with the system-auth variant below.
    a.route('/api/v1/replies', repliesRoute);
    // Reply-download bytes (`/api/v1/media/{token}`) — the byte half of
    // `GET /replies/{postId}/download`. Streams the mp3 rendition and sets the
    // `Content-Disposition` no upstream sets any more, authorized by a scoped
    // short-lived token in the path rather than a bearer: an `<a href>` and an OS
    // download manager can carry one and cannot carry the other. See
    // `rest/media.ts`.
    a.route('/api/v1/media', mediaRoute);
    // Bulk export (`GET /api/v1/exports/replies`) — a paginated manifest of
    // download links over the same inbox set as `/replies/feed`. API-only: the
    // caller fetches the files, so nothing here zips or queues. See `rest/exports.ts`.
    a.route('/api/v1/exports', exportsRoute);

    // Create-reply on behalf of a caller with no user bearer (apps/telephony's
    // IVR flow, system-auth) — unblocks telephony's repoint at this BFF (A5 part 1).
    a.route('/api/v1/system/replies', repliesSystemRoute);

    // People (F5) — the viewer's audience, read from the write-time rollup that
    // `createReplyOrchestrated` maintains. Replaces core-api's
    // `/users/me/audience`, which recomputed it from every prompt and reply.
    a.route('/api/v1/people', peopleRoute);

    // AT Proto OAuth state (Stream 4 F7) — system-auth KV for the store
    // `@bbthorson/atproto-cf-auth` keeps in-flight sign-ins in, from apps/web
    // (`apps/web/src/lib/atproto/auth.ts`). Values are sealed before they
    // arrive. The session store beside it went with `@atproto/oauth-client-node`:
    // identity mode keeps no session.
    a.route('/api/v1/system/atproto-state', systemAtprotoStateRoute);

    // AT Proto identity write path (Stream 4 F7 A2) — the connect + login
    // flows behind apps/web's `/api/v1/atproto/callback`. System-auth; same
    // `users`/`handles` data as core-api, so no data migration.
    // `atproto/signin` issues no credential; it answers with the uid, and the
    // caller mints a session at `/system/auth/session`.
    a.route('/api/v1/system/users', systemBlueskyIdentityRoute);
    a.route('/api/v1/system/atproto', systemAtprotoSigninRoute);

    // One-time-code store for the mobile AT Proto login handoff. apps/web's
    // callback writes the session JWT pair here and deep-links the code to the
    // app; apps/web's public `exchange-code` route redeems it. System-auth only —
    // this hands out live sessions, so it has no public face.
    a.route('/api/v1/system/atproto-handoff', systemAtprotoHandoffRoute);

    // System-auth user reads/mints (F7 C) — `GET /:uid` closes telephony's
    // uid-lookup gap (the public route resolves handles only), and
    // `POST /by-phone` mints the identity behind a voicemail so a caller shares
    // the uid space of the OTP repliers. Mounted after the bluesky-identity
    // router (same prefix; its literal `/:uid/bluesky-identity` path is more
    // specific and would not be shadowed either way).
    a.route('/api/v1/system/users', systemUsersRoute);
    a.route('/api/v1/system/caller-verification', systemCallerVerificationRoute);
    a.route('/api/v1/caller-verification', callerVerificationRoute);
    a.route('/api/v1/metrics', authGateMetricsRoute);

    // Voicemail routing for inbound channels (F7 C, system-auth) — "which of
    // this user's prompts can a caller reach, and which is the default?", in one
    // call. Channel-agnostic on purpose: telephony is the first caller, the
    // Android voicemail app is the second.
    a.route('/api/v1/system/voicemail', systemVoicemailRoute);

    // Session issuance (system-auth) — `/session`, `/session/refresh` and
    // `/session/revoke`, all delegating to `lib/identity/issue-session.ts`.
    // apps/web calls these at login and refresh; see `rest/system-auth-mint.ts`.
    a.route('/api/v1/system/auth', systemAuthMintRoute);

    // Dev fixture provisioning (Drift #8, 2026-08-15) — the write half of
    // `apps/web`'s `/api/auth/dev-login` and `/api/auth/e2e-login`, which used
    // to reach the user directory directly. System-auth AND emulator-gated: it
    // 404s unless `VOXPOP_LOCAL_DEV` is set, because it lets the caller name
    // the uid it creates.
    a.route('/api/v1/system/dev', systemDevRoute);

    // Admin console (specs/admin-dashboard.md) — the internal operator surface.
    // A plain Hono router, so it contributes nothing to /openapi.json by
    // construction: internal, no stability guarantee, same posture as /system/*.
    // Gated by requireAuth() + requireAdmin() on every route; unauthorized
    // callers get 404 so a prober never learns the surface exists.
    a.route('/api/v1/admin', adminRouter);

    // Read-only MCP server and OAuth 2.1 consent/callback routes
    // (`specs/drafts/mcp-server.md`). Plain Hono routers, so they contribute
    // nothing to `/openapi.json` or `openapi.public.json` by construction.
    // Inactive (404) until `OAUTH_KV` is bound on the Worker.
    a.route('/mcp', mcpRoute);
    a.route('/oauth', mcpOAuthRoute);

    // 5. Error handler — last, via onError so it catches throws from any
    //    middleware or handler above.
    a.onError(errorHandler);

    return a;
}
