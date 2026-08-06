# Phase 4a Execution Log — apps/web Firebase Purge & Service Decoupling

> **Execution history, extracted from [`specs/decoupling-migration.md`](../../specs/archive/decoupling-migration.md) on 2026-06-17** to keep that spec directional. This is the operational record: the per-PR sequence of the `firebase-admin` purge out of `apps/web`, and the task-by-task resumption playbook for the DI/`packages/core` moves. **All of it is complete.** Preserved for operators and self-hosters who want to understand how the migration was sequenced — and for the hard-won "Module-load pitfall" lesson at the end, which is still live guidance for anyone touching the service layer.

## Apps/web Firebase Purge Roadmap (Complete)

**Status: complete (2026-05-23).** All ~6 sequenced PRs shipped. `apps/web/src/services/*` is gone; `firebase-admin` is out of `apps/web/package.json`'s `dependencies` and unreachable from production code paths. The remaining dev/test routes use dynamic imports gated by `NODE_ENV !== 'production'`; an ESLint `no-restricted-imports` rule enforces the ban on new code.

The narrative below preserves the per-PR record for future operators and
self-hosters who want to understand how the migration was sequenced. The
Phase 1 strangler (PR #411) moved every `serverProxy` method onto
`httpImpl` → core-api. The follow-up purge of `apps/web/src/services/*`
and `firebase-admin` then ran as the following sequenced PRs:

- **(Strangler Cleanup)** — Extract the `InprocessImpl` type
  contract to its own file (`server-proxy-types.ts`), then delete
  `server-proxy-inprocess.ts`. No behavior change; the wrappers in
  `apps/web/src/services/*` stay (still used by legacy write routes,
  RSS/oEmbed, ivr/, auth-service).
- **PR-A — Port org write methods to core-api.** Add `POST /organizations`,
  `PATCH /organizations/:id`, `POST /organizations/:id/members`,
  `PATCH/DELETE /organizations/:id/members/:userId`, invite endpoints.
  Migrate the dashboard's create-org / member-add / invite UI to call new
  methods. Delete the legacy write halves of the org routes.
- **PR-B — Port users-me writes.** `POST /users/me/switch-org` → core-api.
  Delete legacy route.
- **~~PR-C — Port call-forwarding to core-api.~~ Consolidated into PR-E.**
  Investigation while preparing PR-C revealed that `ivr/forwarding.ts`
  deeply entangles data (Firestore CRUD on
  `users/{uid}/private_data/call_forwarding`) with Twilio orchestration
  (Carrier Insights API for line-type lookup, dedicated-number
  provisioning, carrier-specific forwarding instructions). Splitting
  them across PR-C (data → core-api) and PR-E (logic → apps/telephony/)
  would require an awkward intermediate state where
  `ivr/forwarding.ts` makes same-process HTTP calls to core-api for
  data writes — wasteful until the file actually moves out of
  apps/web. Doing it all together in PR-E (data endpoints + Twilio
  integration + service move) is cleaner. See the closed PR
  https://github.com/bbthorson/vox-pop/pull/417 for the full
  reasoning.
- **PR-D — Decouple oEmbed from `@/services/*` in place. Defer RSS.**
  Original framing was "migrate to core-api at top-level paths." On
  closer inspection, the public-facing URLs for these two routes
  (`app.phonicfactory.com/feeds/@handle/rss`,
  `app.phonicfactory.com/api/oembed`) are referenced by external
  consumers (RSS readers, oEmbed-discovering platforms like WordPress
  / Slack / Notion). The RSS feed self-references its own URL in
  `<atom:link rel="self">`, and oEmbed's `provider_url` identifies
  the app's public front door. Moving the handler to core-api at
  `api.phonicfactory.com` would either break those external
  references or require platform-level rewrite plus a config var in
  core-api pointing at apps/web's host (a service knowing about a
  sibling service's URL — extra coupling).

  Per the architectural plan, RSS + oEmbed are **Reader/Replier
  channel surfaces** that eventually live in `apps/embed/` (planned
  tier-2 channel app), not in core-api. The cleanest near-term move
  is to **decouple in place**: keep the URLs on apps/web, refactor
  the route internals to use `serverProxy` (→ core-api over HTTP)
  instead of importing `@/services/*` directly. Same firebase-purge
  outcome; no URL change for consumers.

  Scope of this PR:
  - oEmbed: refactor done (`serverProxy.feeds.getCachedHandleResolution`
    + `serverProxy.prompts.getCachedPromptData` replace the `@/services/*`
    imports).
  - RSS: **deferred**. Low priority per current product needs (was
    planned for network onboarding which isn't on the near-term
    roadmap). Will move to `apps/embed/` when that workspace is
    created, or get the same in-place decouple treatment if priority
    rises.
- **PR-E — Extract `apps/telephony/` AND port call-forwarding.** Split
  into four sequenced sub-PRs because the surface is large (apps/web
  ivr/ + SIP webhooks + user-facing call-forwarding routes + new
  core-api data endpoints + mobile updates + manual ops steps for
  Twilio + App Hosting). Each ships independently.

  - **PR-E1 — Call-forwarding data endpoints in core-api.** [Merged]
    GET / POST / DELETE / PATCH `/users/me/call-forwarding` — pure CRUD,
    no Twilio. `CallForwardingService` in packages/core + Firebase
    binding in apps/core-api. apps/telephony/ doesn't exist yet; the
    endpoints exist but nothing calls them until PR-E3.

  - **PR-E2 — Scaffold `apps/telephony/` workspace shell.** [This PR]
    Hono app with `/health` + service identity, request-id + error
    handler middleware, pino logger, Firebase App Hosting config,
    esbuild bundle, ESLint config that bans imports from other apps
    and from firebase-admin (data layer is reached via HTTP to
    core-api only). No business logic yet. Manual ops steps to enable
    deploy: create App Hosting backend in console, add Twilio secrets
    to Secret Manager — both deferred until PR-E3.

  - **PR-E3 — Move ivr/ code to apps/telephony/.** [Merged]
    Moved `apps/web/src/services/ivr/` (forwarding.ts, ivr-service.ts,
    lookup.ts, sms.ts, twilio-numbers.ts, carrier-codes.ts, types.ts,
    adapters/) into apps/telephony/. Refactored `forwarding.ts` +
    `ivr-service.ts` to call core-api over HTTP for ALL data — no
    firebase-admin in apps/telephony.

    apps/web's 7 affected routes (3 user-facing call-forwarding + 4
    SIP webhooks) became thin proxies via the new
    `apps/web/src/lib/api/telephony-proxy.ts` helper. User-bearer
    proxies forward the verified bearer; SIP webhook proxies attach
    `Bearer ${SYSTEM_AUTH_TOKEN}`.

    Added five system-auth endpoints to core-api at this point:
    `GET /call-forwarding/by-phone`, `/by-dedicated`, `/by-uid/:uid`,
    `PATCH /by-uid/:uid`, and `POST /api/v1/system/replies`. Plus
    apps/telephony's own `system-auth` + `user-bearer` middleware.

    Twilio SIP signature verification carried over as-is (no
    verification) — explicit follow-up to add it. PR-E4 retires the
    apps/web proxies entirely.

  - **PR-E4 — Move SIP webhooks + retire apps/web parity routes.** [Merged]
    Deleted the 7 apps/web proxy routes (3 call-forwarding +
    phone-lookup + 4 SIP webhooks) plus `apps/web/src/lib/api/telephony-proxy.ts`.
    Added CORS to apps/telephony scoped to `/users/me/*` (SIP webhooks
    stay CORS-free — Twilio is server-to-server). Added a
    `telephonyApi` browser client + `authenticatedApi.telephony.*`
    wrapper to `apps/web` and switched the dashboard's
    CallForwardingSetup to use it. Rewired
    `apps/mobile/src/hooks/useCallForwarding.ts` onto a new
    `telephonyClient` pointed at `EXPO_PUBLIC_TELEPHONY_URL`.
    Twilio webhook URL re-point in the Twilio console is the
    operational follow-up — once telephony deploys with CORS,
    the console flip cuts traffic over.
- **PR-F1 — Decouple RSS route.** [Merged]
  Rewired `apps/web/src/app/(public)/feeds/[handle]/rss/route.ts` to
  fetch via core-api HTTP (`/api/v1/resolve/:handle`,
  `/api/v1/users/:handle/prompts`, `/api/v1/organizations/slug/:slug/profile`).
  Deleted `apps/web/src/services/rss.{ts,test.ts}` (re-export shim);
  redirected `EpisodeRow.tsx`, `OrgPublicProfile.tsx`, and
  `core-services-firebase.ts` to import RSS types/singleton from
  `@vox-pop/core/services/rss` directly.

  **What's still pinned to `apps/web/src/services/`:**

  - `feeds.ts` (and its transitives: `prompts.ts`, `users.ts`,
    `organizations.ts`, `replies.ts`, `hydration.ts`, `storage.ts`,
    all `*-dependencies.ts`, `core-services-firebase.ts`,
    `_lazy-singleton.ts`) — the three `apps/web/src/app/api/v1/people/*`
    routes still import `feedService`. Only `/people/list` has core-api
    parity; `GET /people` and `GET /people/[handle]/replies` need to
    be ported first.
  - `firebase-admin` in `apps/web/package.json` — required by 9 callers
    outside `services/`: 4 notifications routes, 2 atproto, 2 dev/seed,
    plus `lib/api/rate-limit.ts` + `lib/api/idempotency.ts` (middleware
    utilities other routes depend on, so this snowballs).

- **PR-F2 — Port the 3 `/api/v1/people/*` routes.** [Merged]
  Added `GET /api/v1/people` and `GET /api/v1/people/[handle]/replies`
  to `apps/core-api/src/adapters/inbound/rest/people.ts` alongside the
  existing `/list`. Deleted the three apps/web parity routes plus
  the entire `apps/web/src/services/` tree (feeds, prompts, users,
  organizations, replies, hydration, storage, all `*-dependencies.ts`,
  `core-services-firebase.ts`, `_lazy-singleton.ts`). Kept
  `auth-service.ts` — session-cookie issuance is a legitimate
  web-tier concern.

  Net: 26 files / ~2,180 LOC removed from `apps/web`.

  One pre-existing latent bug surfaced during the audit and was
  flagged but NOT fixed: `PeoplePageClient.tsx` expects
  `{ enrichedRepliers }` from `/people/list`, but the endpoint
  returns `{ success, data }`. SSR hydration masks the bug by
  pre-populating the cache in the expected shape. Worth a small
  follow-up fix; orthogonal to PR-F2.

- **PR-F3a — Port small firebase-admin callers + delete idempotency.** [Merged]
  Ported the four small routes (people-notes GET+POST + notifications
  register+disable) to core-api. Both data layouts are per-user,
  one-doc helpers — implemented as small standalone stores
  (`crm-notes-store.ts`, `fcm-token-store.ts`) rather than full
  port/service/binding triplets. Deleted the orphaned
  `lib/api/idempotency.ts` middleware (confirmed zero callers).
  apps/web parity routes + tests deleted; ledger flipped 4 rows from
  `parity` → `core-only`.

  Still pinning `firebase-admin` in apps/web (deferred to PR-F3b):
    - `lib/api/rate-limit.ts` (5-6 surviving production routes use it;
      `auth/session`, `atproto/authorize`, `atproto/disconnect`,
      `seed`, dev routes — plus middleware on routes that may still
      need it).
    - `lib/atproto/client.ts` — transient OAuth state store.
    - `app/api/v1/atproto/disconnect/route.ts` — single FieldValue.delete()
      on a user's bluesky field.
    - `app/api/seed/route.ts` + `app/api/auth/dev-login/route.ts` —
      env-gated dev-only; could stay or be removed.

- **PR-F3b — Drop firebase-admin from apps/web/package.json. [Merged, 5 stages, 2026-05-22 → 2026-05-23]**
  Decision point resolved 2026-05-22: chose Option B (core-api exposes
  a rate-limit-check endpoint). Route-move (Option C) was the
  architecturally tidiest choice but would have required porting
  `/auth/session` (web-only-by-design — per-origin cookie semantics)
  and the deferred `/atproto/*` cluster; the endpoint approach was
  smaller and unblocked the rest of the stages without those upstream
  decisions.

  Stages:
  - **Stage 1 (DONE).** Rate-limit migration. Added `POST /api/v1/system/rate-limit/check` (system-auth) on core-api wrapping the existing `checkRateLimit` middleware function. Replaced `apps/web/src/lib/api/rate-limit.ts` body with an HTTP client to that endpoint. Behavior preserved: per-bucket contention still fails closed (the remote returns 429); systemic Firestore errors on the remote still fail open (the remote returns 200 after the circuit there opens); transport errors on the apps/web side fail open with a 5-failure / 30s circuit breaker. `firebase-admin` no longer pinned by `apps/web/src/lib/api/rate-limit.ts`. `SYSTEM_AUTH_TOKEN` added to apps/web's apphosting.yaml + `.env.example`.
  - **Stage 2 (DONE).** atproto endpoints. Ported `POST /api/v1/atproto/disconnect` to core-api (`apps/core-api/src/adapters/inbound/rest/atproto.ts`), resolving the `web-only-deferred` status — ledger flipped to `core-only`. The OAuth state store in `apps/web/src/lib/atproto/client.ts` swapped from a `firebase-admin`-backed Firestore adapter to an HTTP-backed adapter that calls `/api/v1/system/atproto-state/:key` GET/PUT/DELETE on core-api (system-auth). TTL enforcement (10 min) moved to the core-api side, matching the previous read-on-expiry semantics. apps/web's client-side same-origin carve-out in `lib/api/client.ts` was narrowed from the broad `/atproto` to just the three OAuth-flow endpoints (`authorize`, `callback`, `client-metadata.json`) which stay on apps/web because the OAuth callback URL is PDS-registered to apps/web's origin.
  - **Stage 3 (DONE).** session-verifier swap. Replaced the `firebase-admin`-backed verifier in `apps/web/src/lib/auth/session-verifier.ts` with a `jose`-based implementation that validates Firebase JWTs against the public JWKS for ID tokens + the x509 cert dict for session cookies (custom key resolver, cached per `Cache-Control: max-age`). Generalized to a `verifyToken(token)` method that tries ID-token-first then falls back to session-cookie — mirrors core-api's pattern. Emulator mode uses `jose.decodeJwt` (no signature check) + manual claim validation. Migrated `apps/web/src/lib/api/auth-helper.ts` off `firebase-admin` to route through `sessionVerifier.verifyToken()` — `getAuthenticatedUid` + `getDecodedAuth` now share the same verification path. 15 new unit tests cover claim normalization (uid from sub/user_id, phone_number hoisting from `firebase.identities.phone[0]`), the ID-token → session-cookie fallback, and all four emulator-validation branches.

    Remaining `firebase-admin` reach in apps/web after this stage:
    - `lib/api/session-management.ts` — `createSessionCookie` (stage 4).
    - `lib/firebase/admin.ts` itself — auto-removable once nothing imports it.
    - Dev/admin routes: `auth/dev-login`, `auth/e2e-login`, `seed`, `admin/fix-cors` (stage 5).
    - **`app/api/v1/atproto/callback/route.ts` — writes the bluesky identity (`{handle, did}`) to the user's Firestore doc. Not in stages 4 or 5 as originally scoped; needs a small follow-up port (system-auth endpoint on core-api, same shape as the disconnect port).** Tracking inline here so it's not lost.
  - **Stage 4 (DONE).** session-cookie minting. Added `POST /api/v1/system/auth/mint-session-cookie` on core-api (system-auth; `apps/core-api/src/adapters/inbound/rest/system-auth-mint.ts`). apps/web's `lib/api/session-management.ts` swapped `adminAuth.createSessionCookie(...)` for an HTTP call to that endpoint, and swapped the existing-cookie check from `adminAuth.verifySessionCookie(...)` to the Stage 3 `sessionVerifier`. Same outer behavior: `/api/v1/auth/session` still mints a cookie on apps/web's response (per-origin Set-Cookie semantics), still 401s on a missing or rejected ID token, still 500s on transport / config errors. `expiresInMs` is bounded at the endpoint to Firebase's 5min–14day range. Drops `firebase-admin` from `lib/api/session-management.ts`. Tests: 10 endpoint-level (core-api) + 7 shim-level (apps/web).

    Remaining `firebase-admin` reach in apps/web after this stage:
    - Dev/admin routes: `auth/dev-login`, `auth/e2e-login`, `seed`, `admin/fix-cors` (stage 5).
    - `app/api/v1/atproto/callback/route.ts` — the deferred port flagged in stage 3.
    - `lib/firebase/admin.ts` itself — drops out once all consumers do.
  - **Stage 5 (DONE).** Final firebase-admin drop.
    - Ported the deferred atproto/callback bluesky-identity write to a new system-auth endpoint (`PUT /api/v1/system/users/:uid/bluesky-identity`). apps/web's callback handler is now a thin orchestrator (PDS handshake + state decode + HTTP to core-api).
    - Deleted `app/api/admin/fix-cors/route.ts` — one-shot bucket-config endpoint; `gcloud storage buckets update --cors-file=cors.json gs://BUCKET` is the operator equivalent.
    - Converted the three remaining dev/test routes (`auth/dev-login`, `auth/e2e-login`, `seed`) to use **dynamic** firebase-admin imports gated by the existing `NODE_ENV !== 'production'` early-return. The static imports are gone; `firebase-admin` is only `await import`'d when the guard has already proven we're in dev/test.
    - Moved `firebase-admin` from `dependencies` → `devDependencies` in `apps/web/package.json`. Production code paths no longer reach the SDK; the dev routes that still need it are dev-installed only.
    - Added an ESLint `no-restricted-imports` rule banning `firebase-admin`, `firebase-admin/*`, and `@/lib/firebase/admin` imports across `src/**` with explicit ignore patterns for the wrapper module and the three dev routes. Defense-in-depth against accidental regression.

    Note: Next.js's `output: 'standalone'` traces transitive deps including dynamic imports, so the SDK still appears in the standalone `node_modules` at build time — but it's not reachable from any production code path (the 404 short-circuit guards block the dynamic import before it loads). Fully excluding it from the bundle would require a webpack `IgnorePlugin` configuration in `next.config.js`; deferred as a stretch goal (no current correctness impact).

  PR-F3b complete. `firebase-admin` is out of `apps/web/package.json`'s `dependencies` and unreachable from production code.

Each PR was independently mergeable; the only dependency edges were
PR-F2 needing people-route parity (built in PR-F1 area) and PR-F3
depending on whichever path replaced rate-limit / idempotency
(resolved in PR-F3b stage 1). All shipped on master.

**Two small wrap-ups followed PR-F3b stage 5 as separate PRs:**
- **Webpack `IgnorePlugin`** in `apps/web/next.config.mjs` (PR #462)
  excludes `firebase-admin` from the production `.next/standalone`
  bundle. The SDK was still being traced even after the
  devDependencies move because `output: 'standalone'` walks dynamic
  imports defensively. The hook is conditional on `isServer && !dev`
  so dev mode still resolves the dev/test routes' dynamic imports.
- **`docs-coverage.test.ts` path fix** (PR #461) — the test was using
  `process.cwd()`-relative paths that broke post-monorepo-restructure
  and had been silently failing on master. Switched to
  `fileURLToPath(import.meta.url)`-relative paths; the test catches
  undocumented API endpoints again.

## Resumption Playbook (Complete)

A step-by-step guide for continuing the migration. Each task was self-contained — pick one, execute, verify, stop. **All tasks below are now done; retained as the operational record and for the Module-load pitfall at the end.**

### Before starting any task

1. `git pull` latest master.
2. `cd apps/web && npm run build` — confirm production build is green. (Do NOT rely on `tsc --noEmit` alone; it does not catch module-load-time TDZ bugs, which we hit once already in this migration.)
3. `cd apps/web && npx vitest run` — confirm unit tests pass (254 at last commit, up from 248 after Task C added 6 new UserService tests).
4. If either fails, STOP and investigate before layering more changes on top.

### Task A — Port `organizations.ts` to the DI pattern

**Status:** Done. Commit `3113056`.

**What landed vs. plan:** followed the plan 1:1. One minor deviation — the plan suggested exposing `newMemberId` alongside `newOrganizationId`/`newInviteId`, but member docs are keyed on the caller's `userId` (not a generated ID), so no `newMemberId` was added.

**Effort:** 1.5–2 hours. Mechanical — the pattern is already proven.

**Scope:** 16 service methods. No `runTransaction`. Mostly CRUD + hydration + a couple of batch writes.

**Steps:**
1. Read [`apps/web/src/services/organizations.ts`](../apps/web/src/services/organizations.ts) fully.
2. Create `apps/web/src/services/organizations-dependencies.ts` mirroring the shape of [`prompts-dependencies.ts`](../apps/web/src/services/prompts-dependencies.ts): interface + `firebaseOrganizationDependencies` default impl.
3. Refactor `organizations.ts`: remove `getAdminDb`, `firestore` imports; all data access goes through `this.deps.*`. Keep Zod validation and `hydrationService.*` calls in the service body.
4. **Do NOT add a `hydration` constructor parameter.** Reference `hydrationService` at module scope and call it directly in method bodies. See the "Module-load pitfall" section below for why.
5. No existing tests for organizations to migrate.
6. Verify: `npm run build` + `npx vitest run` + `npx eslint src/services/organizations*.ts`.

**Design notes specific to organizations:**
- `createOrganization` does a batch write (org + owner member record). Split into two separate `deps.*` calls in the service, matching the `createPrompt` + `saveActivity` split in prompts.
- `acceptInvite` reads invite → checks expiry → writes member → updates invite. This is orchestration, not a transaction — sequential service calls is correct.
- Multiple ID domains (orgs, members, invites). Expose `newOrganizationId`, `newInviteId`, `newMemberId` as separate methods rather than a generic `newId(collection)`.
- Timestamps: use `deps.now()` returning `Date` (same pattern as prompts).

**Exit criteria:** zero `firebase*` imports in `organizations.ts` (grep to verify), all tests pass, production build passes.

### Task B — Port `replies.ts` to the DI pattern

**Status:** Done. Commit `61d96da`.

**What landed vs. plan:** followed the "recommended approach" — the transaction is bundled as `deps.createReplyWithCounterIncrement(reply, activity)`. The activity record now travels into the dep alongside the reply, so both write atomically or neither writes (previously the activity `t.set` was conditional inside the transaction body). The ownership check spanning reply → prompt → author was extracted as a shared service-level helper `assertOwnsAllReplies`, used by both `bulkUpdateStatus` and `bulkMarkRead`. Tests rewritten to mock `ReplyDependencies` instead of a fake Firestore — same behavioral coverage at a simpler abstraction level.

**Effort:** 2–3 hours. Most of it straightforward; one method has real complexity.

**Scope:** 10 methods, of which **`createReplyTransaction` uses `runTransaction`** — this is the risk concentration. Also uses `FieldValue.arrayUnion`, `FieldValue.increment`, `FieldValue.serverTimestamp`.

**Key design decision — how to model transactions:**
- **Recommended approach:** collapse the transaction into a single high-level dep method, e.g. `deps.createReplyWithCounterIncrement(reply, promptId)`. The implementation internally does `runTransaction`. Not a generic abstraction; a named operation.
- Do NOT try to expose a generic `deps.runTransaction(fn)` with a portable `Transaction` type — Firestore's transaction API doesn't map cleanly to Postgres transactions and would become a leaky abstraction.

**Steps:**
1. Grep for `createReplyTransaction` call sites — understand who depends on the current return shape.
2. Sketch the dep interface with special attention to the transaction bundling.
3. Port the non-transaction methods first (same template as prompts).
4. Port the transaction method last.
5. **Before merging:** confirm existing tests exercise the transaction path. If not, add an integration test — transaction atomicity regressions are silent data-integrity bugs.

**Things to watch for:**
- `bulkMarkRead` uses `FieldValue.arrayUnion` — expose as `deps.markReplyRead(replyId, userId)` internally.
- `updateReplyStatus` and `bulkUpdateStatus` do author checks spanning prompt + reply lookups. Keep that orchestration in the service layer.

### Task C — Port `users.ts` to the DI pattern

**Status:** Done. Commit `631f961`.

**What landed vs. plan:** all three design decisions followed the plan. Firebase Auth is a single narrow `getPhoneNumbersForUids(uids): Map`. The handle-swap transaction is collapsed into `deps.updateUserProfile`. The circular dep uses the lazy-getter pattern:

```typescript
constructor(
  private readonly deps: UserDependencies = firebaseUserDependencies,
  promptServiceOverride?: PromptServiceLike,
) {
  this._prompts = promptServiceOverride;
}

private get prompts(): PromptServiceLike {
  return this._prompts ?? modulePromptService;
}
```

One refinement: `ensureUserStub` returns a `boolean` so `ensureUserExists` can gate the General Inbox prompt creation on the "was just created" signal — the order invariant (user first, then prompt) is preserved and now asserted by a test. Tests expanded from 2 to 6 cases (inbox creation order, handle lowercase normalization, ConflictError propagation, phone-number enrichment, two pre-existing coverage cases retained).

**Effort:** 3–4 hours.

**Scope:** 9 methods. Two transactions (`updateUserProfile` handle swap, `ensureUserExists` lazy creation). Integration with Firebase Auth (`getUsers([...])` for phone enrichment). Circular dependency on `promptService.createPrompt`.

**Three design decisions to make:**

1. **Firebase Auth integration.** Abstract as `deps.getPhoneNumbersForUids(uids: string[]): Promise<Map<string, string>>`. Minimum scope. A larger abstraction (extracting all identity-provider calls) can come later.

2. **Circular dep with `promptService`.** In `ensureUserExists`, users → prompts → users. Inject `promptService` via the `UserService` constructor. **Critical:** do NOT use `promptService` as a default constructor parameter value — that triggers the TDZ bug. Accept it as optional, resolve it lazily via a getter (see "Module-load pitfall" below).

3. **Handle swap transaction.** Same pattern as replies — bundled named dep method: `deps.swapHandle(oldHandle, newHandle, userId)`.

**Steps:**
1. Non-transaction methods first.
2. Firebase Auth abstraction second.
3. Circular-dep injection third (carefully).
4. Transactions last.
5. Update [`users.test.ts`](../apps/web/src/services/users.test.ts) — 2 existing tests will need to mock `UserDependencies` instead of Firestore.

**Things to watch for:**
- `ensureUserExists` creates a "General Inbox" prompt via `promptService.createPrompt`. Order matters: user written, THEN prompt. Must remain that order post-refactor.
- Handle swap is a data-integrity hotspot. Add an integration test that exercises concurrent handle claims if one doesn't exist.

### Task D — Service-to-service DI (Phase 2.5)

**Status:** Prototype landed. `feeds.ts` now runs through a `CoreServices` DI container; class body is Firebase-free at the module-graph level. Full rollout to `hydration-deps.ts`, the prompts→users dynamic import, and eventual `packages/core/` placement still pending.

**The problem:** core-side services still need to call other services. `feeds` calls `userService`; `hydration-deps` calls `userService`; `promptService` dynamically imports `userService`. If the callee lives in `apps/web/` and imports `firebase-admin`, core gains a transitive Firebase dependency via the call — breaking the Firebase-free invariant even though `packages/core/package.json` looks clean.

**Three approaches considered:**

1. **Atomic migration.** Only move to core when every service in the dependency graph has been ported to DI. Coordinates well but requires finishing all of A/B/C first.
2. **DI container at the boundary.** Core exposes a `CoreServices` interface holding references to all abstracted services. Each core service takes `CoreServices` via constructor. `apps/web/` creates the concrete `CoreServices` wiring up Firebase-backed implementations. Tests pass mock contexts. Most flexible; most plumbing. **(Chosen)**
3. **Explicit adapter shims.** Core declares per-service interfaces it expects; `apps/web/` provides bindings. Between (1) and (2) in complexity.

#### The pattern (as prototyped on `feeds.ts`)

Two new files, side-by-side with the `*-dependencies.ts` files introduced by Tasks A/B/C:

- [`core-services.ts`](../apps/web/src/services/core-services.ts) — pure type-only contracts. Declares one narrow interface per peer service (`PromptServiceContract`, `UserServiceContract`, `OrganizationServiceContract`, `ReplyServiceContract`, `RssServiceContract`) plus the `CoreServices` aggregate. **Crucially: no runtime imports of sibling service modules.** Importing this file pulls in zero `firebase-admin`.
- [`core-services-firebase.ts`](../apps/web/src/services/core-services-firebase.ts) — the wiring binding. Imports the concrete `promptService`, `userService`, etc. singletons and exposes them as `firebaseCoreServices: CoreServices`. Wraps hot RSC lookups (currently just `getUserDataByUid`) with React `cache()` so that caching is a binding concern, not a service-contract concern.

Core-destined services (starting with `feeds.ts`) take a `CoreServices` constructor parameter:

```typescript
export class FeedService {
  constructor(private readonly services: CoreServices = firebaseCoreServices) {}
  // ...
  async resolveHandle(handle: string) {
    const user = await this.services.users.getUserData(handle);
    // ...
  }
}
```

The class body imports only `type { CoreServices }` and `shared/types` — zero runtime deps on peer services. The only Firebase-touching line in `feeds.ts` is the default parameter `= firebaseCoreServices`; that line is the **single controlled seam** that splits cleanly when the file physically moves: class goes to `packages/core/`, singleton construction stays in `apps/web/`.

#### Design principles

- **Narrow contracts, expanded on demand.** Each `*ServiceContract` contains only the methods an existing core caller uses. Don't mirror entire service surfaces speculatively — expand when a new caller needs a new method.
- **Contract file is type-only.** `core-services.ts` has no runtime imports of `./prompts`, `./users`, etc. If it did, importing the contracts would transitively pull in Firebase, defeating the point.
- **Binding owns caching.** React `cache()` wraps live in `core-services-firebase.ts`. The contracts (`getUserDataByUid`) stay caching-agnostic so alternate bindings (Postgres, in-memory test doubles) aren't forced to reimplement RSC dedup.
- **Tests construct their own `CoreServices`.** No need to mock `firebase-admin` or `getAdminDb`. See `replies.test.ts` and `users.test.ts` for the pattern — the same shape applies to core-service tests.

#### Exit criteria — progress

- ✅ `feeds.ts` runs through `CoreServices`. The `FeedService` class has zero runtime imports of peer services; the single Firebase seam is the default parameter.
- ✅ Pattern documented here.
- ✅ `hydration-dependencies.ts` retrofit — userService calls now go through `firebaseCoreServices.users.getUsersByIds` so peer-service access is uniform across the binding layer.
- ✅ `prompts.ts` retrofit — the dynamic `await import('@/services/users')` is gone; `this.services.users.getUserDataByUid()` replaces it. **Required the lazy-getter pattern**: `PromptService` participates in a `prompts → core-services-firebase → prompts` module cycle, so `firebaseCoreServices` cannot appear as a default constructor parameter value (would TDZ when the `promptService` singleton is constructed at module load). The getter defers resolution to method-call time. This reproduced the exact failure mode documented in "Module-load pitfall" below — the build breaks with "Failed to collect page data", not a TypeScript error. `npm run build` caught it; `tsc --noEmit` did not.
- ✅ `feeds.ts` physically moved to `packages/core/` — Task E.1 landed.

### Task E — File moves into `packages/core/`

**Status:** Complete.

Move the already-portable files one at a time:
1. ✅ **`feeds.ts`** — E.1 landed. `FeedService` class and `CoreServices` contracts live in [`packages/core/services/`](../packages/core/services/). The `feedService` singleton, React `cache()` helpers, and the Firebase-wired `CoreServices` binding stay in [`apps/web/src/services/feeds.ts`](../apps/web/src/services/feeds.ts) as the composition layer. Consumer import paths (`@/services/feeds`) unchanged — zero callsite churn. Winston logging in the core class was replaced with `console`.
2. ✅ **`rss.ts`** — E.2 landed. Moved to [`packages/core/services/rss.ts`](../packages/core/services/rss.ts). Unlike feeds, it has no peer-service dependencies and no Firebase binding — the singleton itself lives in core. [`apps/web/src/services/rss.ts`](../apps/web/src/services/rss.ts) is now a thin re-export shim preserving the `@/services/rss` import path for existing consumers. `RssSummary` type re-imported cleanly in `core-services.ts`. `rss-parser` added to core package deps.
3. ✅ **`storage.ts`** — port + move landed. Unlike feeds/rss, StorageService directly used `getAdminStorage` from `firebase-admin` and couldn't move as-is. Treated like the Medium-tier services: defined a `BlobStore` interface in [`packages/core/ports/storage-dependencies.ts`](../packages/core/ports/storage-dependencies.ts) (`upload`, `getSignedUrl`, `extractObjectPath` — each provider knows its own URL patterns), factory function `makeStorageService(blob)` in [`packages/core/services/storage.ts`](../packages/core/services/storage.ts) returns the same const-object shape consumers have always used. The Firebase Storage impl stays in [`apps/web/src/services/storage-dependencies.ts`](../apps/web/src/services/storage-dependencies.ts). No lazy-singleton needed — StorageService is not part of CoreServices, so no module-load cycle.
4. ✅ **`hydration.ts`** — E.3 landed. `HydrationService` class and the `HydrationDependencies` interface both live in [`packages/core/services/`](../packages/core/services/) as two files (class in `hydration.ts`, interface in `hydration-dependencies.ts`). The Firestore-backed `firebaseHydrationDependencies` binding stays in [`apps/web/src/services/hydration-dependencies.ts`](../apps/web/src/services/hydration-dependencies.ts) — it imports the interface from core and the `firebaseCoreServices` binding. [`apps/web/src/services/hydration.ts`](../apps/web/src/services/hydration.ts) is a thin composition shim creating the `hydrationService` singleton. This is the **split pattern** that E.4 will reuse: contract + class in core, Firebase-wired binding in apps/web, singleton construction in apps/web composition shim.
5. ✅ **`prompts.ts`, `organizations.ts`, `replies.ts`, `users.ts`** — E.4 landed. All four class definitions live in [`packages/core/services/`](../packages/core/services/) with matching `*-dependencies.ts` interface files. Firebase-wired bindings + singletons stay in `apps/web/`. Phase 2 (CoreServices contracts expanded with `HydrationServiceContract`, plus extra PromptServiceContract/UserServiceContract methods) replaced all module-scope peer-service references with `this.services.*`. Phase 3 (the physical move) required a new pattern: `apps/web/src/services/_lazy-singleton.ts`. The four composition shims all participate in a module-load cycle with `core-services-firebase.ts` — eager `new XService(deps, firebaseCoreServices)` reads the binding while it's TDZ. A Proxy-based `lazySingleton` defers construction to first-method-access, by which point every module has loaded. `feeds.ts`, `rss.ts`, and `hydration.ts` don't need this (downstream of the cycle, or their constructors don't read `firebaseCoreServices` eagerly).

### E.1 workspace plumbing (reference for future moves)

Established during Task E.1 — subsequent moves can follow the same shape:
- `packages/core/package.json` depends on `@vox-pop/shared: *`.
- `packages/core/tsconfig.json` path-maps `shared/*` → `../shared/*` so type imports from shared resolve.
- `apps/web/package.json` depends on `@vox-pop/core: *`.
- `apps/web/tsconfig.json` path-maps `@vox-pop/core/*` → `../../packages/core/*` so Next.js's bundler resolves core source files directly (matching the shared-package pattern).
- Core source files are plain `.ts` (no `'server-only'`, no `@/` aliases, no Winston). Composition files in `apps/web/` add those concerns.

Each move updates all import sites in `apps/web/` from `@/services/*` to `@vox-pop/core/*`. Low blast radius per file, but wide surface if attempted all at once.

### Off-limits / deferred

- **IVR (`services/ivr/*`).** Feature-level hardening needed first per user directive. Do not port or move until explicitly signaled.
- **RSS route handler.** Blocked on podcast strategy decision (see the Open Questions in `decoupling-migration.md`).
- **`auth-service.ts`.** Client-side only. Not in Phase 2 scope.

### Module-load pitfall (learned the hard way)

> **Still-live guidance** — this applies to anyone touching the service layer, even though the migration that surfaced it is complete.

The hydration + prompts + users services have a module-import cycle:
```
hydration → hydration-dependencies → users → prompts → hydration
```

This worked before the DI refactor because cross-service references happened in **method bodies** (evaluated at runtime, after all modules loaded). It breaks if a cross-service singleton is used as a **default constructor parameter value**, because:

```typescript
export const promptService = new PromptService();  // module-load time
// PromptService constructor has `hydration: HydrationService = hydrationService`
// At this moment, hydrationService is in TDZ → webpack throws at build
```

**Rules:**
1. Never reference a sibling-module singleton in a default parameter expression.
2. Reference module-level singletons inside method bodies (they're resolved at call time).
3. If you need DI of a sibling singleton, use a lazy getter pattern:
   ```typescript
   constructor(private readonly _override?: HydrationService) {}
   private get hydration() { return this._override ?? hydrationService; }
   ```
4. Always `npm run build` before committing service-layer changes. `tsc --noEmit` does not catch this class of bug.
