---
status: draft
last_validated: 2026-10-17
---

# Public API spec — audit of the BFF and a proposal

**Question:** can the route and schema organization of `apps/vox-pop-api`
support generating a **public** OpenAPI spec for a developer docs site?

**Short answer:** yes for the *mechanism*, not yet for the *content*. The BFF
already knows, in machine-readable form, which session audiences each route
accepts. That is exactly what a filtered spec needs, and it only has to be
emitted. What blocks publishing is what such a spec would show: owner-tier and
`*Record` shapes in responses, descriptions written for this repo's maintainers,
an error contract with no enumerable codes, and no versioning policy. Today the
filter would select **one** operation, the export, plus the token exchange that
precedes it. So the first public spec is small, and that is the right size.

Audited at `ec919306` (master, 2026-10-14). Snapshot: 63 paths, 77 operations,
17 named components, `info.version` `0.1.0`.

> Draft. Built so far: the four metadata fixes in § What this PR already
> fixed, and Phase 1 item 1 — steps 1 and 2 of the proposal (derived
> `x-voxpop-audiences` and `security` in
> `apps/vox-pop-api/src/lib/openapi-route.ts`, the filter in
> `apps/vox-pop-api/src/lib/public-openapi.ts`, and the committed
> `apps/vox-pop-api/openapi.public.json`). Step 1.4 (a separate public
> `apiToken` scheme) is not built: the public document keeps `bearerAuth` with
> a caller-facing description. Phase 1 items 2 and 3 are built for the three
> public operations: the snake_case error-code registry
> (`apps/vox-pop-api/src/lib/error-codes.ts`, `ACCOUNT_DISABLED` and
> `RATE_LIMITED` renamed with their first-party callers updated rather than
> aliased), per-operation `x-voxpop-error-codes` typed as an enum in the public
> document, `x-voxpop-public-description`, response examples, and the step 3
> publication gate in `apps/vox-pop-api/src/openapi-contract.test.ts` (error
> codes, an example and a vocabulary denylist; the named-component and
> `Idempotency-Key` checks are not built). Phase 1 item 4 (the versioning
> policy) is `docs/api-versioning.md`. **Contract `0.1.1` (2026-10-17)**
> published the embed widget's three calls (`getPrompt`, `getPublicProfile`,
> `uploadPendingAudio`) ahead of open-sourcing `apps/embed`. The opt-in
> `x-voxpop-public` now also admits an `optionalAuth()` route, published as
> its anonymous call only; runtime authorization is unchanged. They ship
> `preview` with the shape findings below (B3) unfixed, by decision: the wire
> is what the embed already reads. `GET /prompts/{postId}`'s
> `AntiphonyPromptSummary` is published as `PromptView`, by a component
> rename in the filter, not a schema change.
> `apps/vox-pop-api/src/embed-public-surface.test.ts` fails if the embed's
> source names a path outside the public document. **Contract `0.2.0`
> (2026-10-17)** narrowed the two anonymous reads to what a caller with no
> credential receives: `x-voxpop-public-response` swaps the route's 200 `data`
> for a public schema (`apps/vox-pop-api/src/lib/public-views.ts`) in the public
> document only, so `PromptView` and `ProfileView` there no longer name the
> author's PII, the reach counts, the engagement rollup or `viewer`. It also
> made two runtime changes: reach counts are composed for the author only, and
> `authorDid` reaches other readers only while the author shows Bluesky
> publicly. Every other change is a proposal.

---

## Context, as decided earlier

- Third-party access is a personal API key (`users-api-keys.ts`), exchanged at
  `POST /api/v1/auth/token` (`auth-token.ts`) for a 15-minute session JWT with
  the `api` audience.
- `requireAuth()` defaults to `['creator']`
  (`apps/vox-pop-api/src/middleware/auth.ts:58`), so an `api` token gets 403
  everywhere except routes that name it. Today only `GET /api/v1/exports/replies`
  does (`apps/vox-pop-api/src/adapters/inbound/rest/exports.ts:104`).
- **Docs direction:** a filtered public spec whose membership comes from the
  same declaration that enforces access, so the docs cannot drift from
  authorization. It renders first in a `/developers` section of `apps/public`
  (guides for the embed widget, oEmbed and export, plus a Scalar reference).
  A Starlight site like docs.antiphony.dev comes later if the content grows.
- `/api/v1/system/*` is excluded from `openapi.json` (`docs/system-api.md`).
  Same-origin routes live in apps/web (`SAME_ORIGIN_PATHS` in
  `packages/bff-client/client.ts`).

---

## What is already in good shape

Credit first, because several of the hard parts are done and the proposal
builds on them.

- **Every route declaration goes through one helper.** `createAppRoute`
  (`apps/vox-pop-api/src/lib/openapi-route.ts:90`) is enforced by the
  `vox-pop/use-create-app-route` ESLint rule (`eslint-rules/use-create-app-route.mjs`).
  That gives one place to emit audience metadata.
- **Middleware describes itself.** `requireAuth`, `optionalAuth` and
  `rateLimit` tag themselves with a `RouteEffect`
  (`apps/vox-pop-api/src/lib/route-effects.ts:29-42`), and the
  `auth-required` effect already carries the accepted `audiences`
  (`route-effects.ts:38`). This is the data the filter needs.
- **The contract is test-pinned against the emitted document**
  (`apps/vox-pop-api/src/openapi-contract.test.ts`). It checks a 500 and a 429
  on every operation, a unique camelCase `operationId` on every operation
  (true today: 77 of 77 unique, none missing), a tag and a summary on every
  operation, the success/error envelope on every JSON response, the set of
  public routes, the system-surface exclusion, and ambiguous path pairs.
- **Internal surfaces are excluded by construction.** The system, admin,
  call-forwarding, dev-avatars and `auth/session` routers are plain `Hono`
  rather than `OpenAPIHono`, so they contribute no definitions
  (`apps/vox-pop-api/src/app.ts:262`, `:343`, `:453`).
- **The export route reads like a public endpoint already.** It has a
  purpose-built, named response item (`ExportReplyItem`,
  `exports.ts:54-67`), a cursor page, an explicit link-expiry story, and a
  "from a script" paragraph.

---

## Findings, ranked by how much each blocks a public spec

Severity:
- **Blocker:** a public spec cannot ship until this is fixed.
- **Before GA:** tolerable in a "preview" reference, not in a stable one.
- **Hygiene:** worth fixing, but nothing waits on it.

### B1 · Blocker: the audience is enforced but never emitted

`createAppRoute` reads the `auth-required` effect only to write a 403
description string (`openapi-route.ts:46-60`). The emitted operation has no
field that says "this accepts `api`". The audience appears only inside prose,
for example `Session audience not permitted (requires creator or api)` on
`exportReplies`. A filter would have to regex a description, which is the drift
this design exists to prevent.

Two smaller gaps sit in the same place:

- `optionalAuth()` takes `audiences` (`auth.ts:87-88`) but tags itself
  `{ kind: 'auth-optional' }` without them (`auth.ts:137`,
  `route-effects.ts:40`). A route's audience set is therefore unknowable for
  the three optional-auth routes.
- A route with **no** auth middleware has no effect at all. "Anonymous" is
  inferred from absence, which cannot distinguish a deliberately public route
  from a forgotten `requireAuth()`. The contract test covers this today by
  pinning the list by hand.

### B2 · Blocker: the security declarations describe the first-party client, not a caller

- `bearerAuth` is the only scheme, and its description is about our own
  plumbing: "the session cookie forwarded as a bearer by `serverProxy`"
  (`app.ts:181-187`). A partner cannot tell from the spec that only a token
  from `POST /auth/token` works, or that it lasts 15 minutes.
- Until this PR, four credential-free routes were documented as needing a
  bearer, `POST /api/v1/auth/token` among them. That is the single route a
  partner calls first. They inherited the document-wide default because nothing
  derives `security` from the middleware. They are fixed now (see § What this
  PR already fixed), but the cause remains: `security` is hand-written while
  `401`/`403`/`429` are derived.
- Optional-auth routes keep the bearer default
  (`openapi-contract.test.ts`, "opts out of auth only on the fully public
  routes"). In OpenAPI, "bearer optional" is written
  `security: [{}, { bearerAuth: [] }]`. Today they read as "bearer required".

### B3 · Blocker: response schemas expose internal and owner-tier shapes

These are the shapes a partner would code against, so they cannot change after
publication.

- **`ComposedReplyView.author` is typed as the full `ProfileView`**
  (`apps/vox-pop-api/src/lib/composed-reply-view.ts:32`). That is the self/admin
  tier, with `email`, `phoneNumber`, `settings`, `blockedUsers`, `reportCount`
  and `isBanned` (`packages/shared/types/views.ts:151-156`). At runtime a
  non-owner gets the basic projection through a raw cast,
  `toProfileViewBasic(profile) as ProfileView` (`composed-reply-view.ts:106`).
  The *data* is correctly tiered. The *contract* says every reply can carry its
  replier's email, and the tiering lives in code rather than in the type
  (`apps/vox-pop-api/src/lib/openapi-components.ts:111-116` says so). A generated
  client would model PII fields that never arrive.
- **`*Record` shapes are response components.** `ConnectorConfigRecord`
  carries `ownerId`, `secretRef` and storage-path commentary
  (`packages/shared/types/records.ts:595-635`). `ScreeningRuleRecord` carries
  `ownerId` (`records.ts:655-657`). Both are registered as public component
  names (`openapi-components.ts:146`, `:152`). `CLAUDE.md` defines Records as
  persisted shapes and Views as client-facing ones, so these responses break the
  repo's own rule.
- **Names describe our supply chain, not the domain.** `AntiphonyPostView` and
  `AntiphonyPromptSummary` (`apps/vox-pop-api/src/lib/antiphony-post-view.ts:44`,
  `:118`) are the core read shapes. A partner would read these names as
  "Prompt" and "Reply". `ComposedReplyView` has the same problem.
- **Dead and duplicate fields.** `aiSummary` and `aiLabels`
  (`composed-reply-view.ts:44-45`) have not been produced since 2026-10-07
  (Clef cannot write text, see `CLAUDE.md`). `transcription` duplicates
  `embed.transcript.text` (`composed-reply-view.ts:101`).
  `getOrganizationProfileBySlug` returns `prompts: z.array(z.unknown())`, which
  is always empty
  (`apps/vox-pop-api/src/adapters/inbound/rest/organizations.ts:116`).
- **Enum casing is inconsistent across the same object.** `sentiment` and
  `energyLevel` use `Positive`/`High`, while `status` and `aiStatus` use
  lowercase.
- **Protocol leaves pass straight through.** `PostRecordPublic`,
  `AudioEmbedView`, `AudioEmbed` and `ViewerState` are `@antiphony/shared`
  shapes, pinned exactly at `0.9.0` (`packages/shared/types/audio.ts`). If they
  are published as-is, every Antiphony contract bump becomes a Vox Pop public
  contract change, decided in another repo. `uri`, `cid` and `record.reply`
  StrongRefs are atproto vocabulary that a podcast-tools partner will not
  expect.

### B4 · Blocker: descriptions are written for maintainers

19 of 77 operation descriptions name internals such as BFF, Antiphony, the
dashboard, apps/web, a spec path, a stream/feature code, a "handler note",
`serverProxy`, a collection name or Twilio. Some examples:

- `listReplyFeed`: "The dashboard's cross-prompt Replies feed. Fronts Antiphony
  `GET /api/v1/posts?rootAuthor=<viewer>`… applied in-process".
- `getPublicProfile`: "…which is what apps/web's `allowNull` read maps to null".
- `listChannels`: "Read-only (Phase 1 of specs/channels.md)".
- `switchActiveOrganization`: "**Does not yet persist the selection**, see the
  handler note".
- `getPrompt` and `updatePromptStatus` use Express-style `:postId` path syntax in
  prose, while the paths use `{postId}`.

Most of these are true and useful to the reader they were written for. The fix
is a second, outsider-facing text for the operations that get published, not a
rewrite of the internal one (see § Proposal, step 3).

Examples are nearly absent: 9 field-level `example`s across all route files,
and no response examples. A Scalar reference with no examples is a schema
browser.

### B5 · Blocker: error codes are optional, unenumerated and inconsistently cased

- The documented error schema has `code: z.string().optional()`, plus `issues`
  and `details` typed `unknown`
  (`apps/vox-pop-api/src/lib/openapi-envelopes.ts:35-44`). No operation says
  which codes it can return.
- About 218 `errorEnvelope(c, …)` call sites produce 24 distinct literal codes.
  Most errors carry no code at all.
- Casing is mixed, including on the codes an `api` caller is most likely to see:
  `invalid_api_key` (`auth-token.ts:65`) and `audience_not_permitted`
  (`auth.ts:228`) are snake_case, while `RATE_LIMITED`
  (`apps/vox-pop-api/src/middleware/rate-limit.ts:234`) and `ACCOUNT_DISABLED`
  are SCREAMING_CASE. `api_key_limit` (`users-api-keys.ts:98`) is lowercase. The
  OTP route uses `TOO_MANY_REQUESTS` where the middleware uses `RATE_LIMITED`.
- The envelope itself is sound and enforced: `requestId` is always present, and
  two ESLint rules plus a contract test keep the shape. Its weakness is only the
  `code` field.

### B6 · Blocker: there is no version or stability policy

- `info.version` has been `0.1.0` since the spec was first emitted
  (`app.ts:88`). The root service-info route repeats it as a **second literal**
  (`app.ts:212`), so the two can drift.
- No changelog, no deprecation signal (OpenAPI `deprecated`, a `Deprecation` or
  `Sunset` header) and no statement of what `/api/v1` promises. The
  `/v1` prefix is the only version signal, and `docs/API.md` describes the
  surface as internal.

### G1 · Before GA: pagination is not uniform

- `{ items, nextCursor }` is used by `listPrompts`, `listPromptsByAuthor`,
  `listPromptReplies`, `listOrganizationPrompts`, `listReplyFeed` and
  `exportReplies`.
- **Bare arrays:** `listPeople`
  (`apps/vox-pop-api/src/adapters/inbound/rest/people.ts:33`),
  `listOrganizations`, `listOrganizationMembers`, `listScreeningRules` and
  `listHandles`. These cannot gain pagination without a breaking change.
- `{ items }` without a cursor on `listApiKeys` (`users-api-keys.ts:56`), and
  `{ items, query }` on `searchReplies`.
- Page sizes vary: `listPromptsByAuthor` takes 1–100 (default 100), and
  `exportReplies` takes 1–50 (default 25). Cursors are described as "the last
  post id" on some routes and as opaque on others.

### G2 · Before GA: rate limits are prose, keyed per IP, and send no headers

- The budget is written into the 429 description, for example "(10 per 1 min)"
  (`openapi-route.ts:62-74`). That is better than nothing, but not
  machine-readable.
- Buckets are keyed by client IP unless a `customKey` is passed
  (`rate-limit.ts:230`), and no route passes one. An `api` caller behind shared
  egress (a CI runner, a Zapier-style host) shares a bucket with strangers. A
  partner's own limit cannot follow their key.
- No `RateLimit-*` or `Retry-After` header is emitted, so a client can only back
  off blind.

### G3 · Before GA: path and method naming is inconsistent

Internal callers can live with these. Published, they cannot be renamed.

- Verbs in paths and RPC-style POSTs: `POST /users/me/delete`,
  `POST /notifications/register-token`, `/disable-token`, `/token-status` (a
  read sent as POST), `POST /users/switch-org`, `POST /users/badges/read`, and
  `POST /connectors/{connectorType}/enable` and `/disable`.
- Different parameter names for the same resource: `/replies/{replyId}`
  (`replies.ts:332`) beside `/replies/{postId}/notes`, `/status`, `/read` and
  `/download` (`replies.ts:452-605`).
- The same operation uses different methods on sibling resources: reply notes
  are `PATCH` (`replies.ts:452`), while person notes are a merge-write `POST`
  (`people.ts:216`).
- `/users/*` is three routers sharing one prefix (`users-me.ts`,
  `users-actions.ts`, `users-public.ts`). `/users/{handle}` shadows
  `/users/me`, `/handles` and `/switch-org` by mount order. The contract test
  pins 13 such ambiguous pairs.
- The `Users` tag spans the viewer, public profiles and `/resolve`.
  `listChannels` is double-tagged `Users` and `Channels`.

### G4 · Hygiene: schemas are split across files with no rule

- Request codecs live partly in `packages/shared/api-codecs.ts` (11 route files
  import it) and partly inline in route files (`exports.ts:44-83`,
  `auth-token.ts:28-37`).
- `api-codecs.ts` still exports the superseded `PromptSummaryViewSchema`
  (`packages/shared/api-codecs.ts:100`), which `antiphony-post-view.ts:50`
  calls "stale". It also exports 25 `Admin*` schemas for a surface that is
  not in the spec.
- Only 17 schemas are named components. Most response bodies are anonymous
  inline objects, for example `{ defaultPromptId, extensions }` and
  `{ available, reason, owned }`. A generated SDK names those by position.

### G5 · Hygiene: idempotency is narrow but correct

`Idempotency-Key` is accepted on `createPrompt` and `createReply`, declared as
a header parameter, with a 24h TTL and 409 on in-flight reuse
(`apps/vox-pop-api/src/lib/idempotency.ts`). Neither route is a public
candidate yet. Any public **write** should adopt the same header from day one.

---

## Public-candidate routes

What a partner (a podcast host's tooling, an editing pipeline, a CRM sync)
would plausibly need, and whether today's route is shaped for it.

| Need | Route today | Audience today | Verdict |
|---|---|---|---|
| Authenticate | `POST /auth/token` | none (key in body) | **Ready.** Publish as is. |
| Bulk-download reply audio | `GET /exports/replies` | creator, api | **Ready with edits.** Strip the "Settings" UI reference and add examples. |
| Fetch the bytes the export links to | `GET /media/{token}` | path token | **Ready.** Link from the export doc, since the token is the credential. |
| List my prompts | `GET /prompts` | creator | **Shape not ready.** It returns `AntiphonyPromptSummary` (protocol leaves, owner-only `engagement`). Needs a `Prompt` resource. |
| Get one prompt | `GET /prompts/{postId}` | optional | Same shape problem. **Published in `0.1.1`** as the embed's read (anonymous call only, `preview`), shape unchanged. |
| List replies, with transcripts and scores | `GET /replies/feed`, `GET /replies/{replyId}` | creator | **Not ready.** `ComposedReplyView` is UI-shaped (B3), and the feed filters run in-process over Antiphony pages. Needs a purpose-built `Reply` resource. |
| Search transcripts | `GET /replies/search` | creator | **Not public-grade.** It is a bounded scan of the latest 100 replies (`replies.ts:253`), not an index. |
| Triage (mark read, archive, notes) | `POST`/`DELETE /replies/{postId}/read`, `PATCH …/status`, `…/notes` | creator | Plausible later writes. They need `Idempotency-Key` and a consistent path parameter first. |
| Listener CRM | `GET /people`, notes, merge | creator | **No for v1.** It carries phone numbers (`people.ts`), and the merge map is UI state. |
| Be told when a reply arrives or is scored | *nothing* | — | **Missing.** Webhooks do not exist (see Phase 3). |
| Embed a prompt / oEmbed | `apps/public/src/pages/api/oembed.ts`, `apps/embed` | public | The widget and oEmbed are not BFF routes: **guides, not reference.** The three BFF calls the widget makes (`GET /prompts/{postId}`, `GET /users/{handle}`, `POST /audio/upload-pending`) are in the reference since `0.1.1`. |

The pattern: the routes that are ready were **built for a script**. The rest
were built for our UI and composed for it, and they should get **new public
resources** beside them rather than be promoted as they are.

A sketch of the two resources the partner surface turns on, both deliberately
flat. `ExportReplyItem` is the precedent.

```text
Prompt  { id, title, text, createdAt, status, replyCount, lastReplyAt,
          audio: { url, durationMs, expiresAt } | null,
          shareUrl }

Reply   { id, promptId, parentId, createdAt, status, isRead,
          replier: { handle, displayName } | { kind: "phone", label },
          audio: { url, durationMs, expiresAt } | null,
          transcript: { text, status } | null,
          scores: { sentiment, energy, engagement, status } | null }
```

These would be **views over the existing composition**, served from new
`api`-audience routes such as `GET /prompts/{id}`-style reads under a public
tag. They are not changes to the wire shapes the apps consume.

---

## Proposal: one declaration for enforcement and docs

### The rule

> **An operation is in the public spec if and only if its auth middleware
> accepts the `api` audience**, plus the explicitly listed anonymous entry
> points that a caller needs before holding a token.

Enforcement already reads `audiences` from `requireAuth({ audiences })`. The
change is to make `createAppRoute` **emit** the same value, so the docs
generator filters on the same array that the runtime checks.

### Step 1: emit the audience (small, mechanical)

1. **Tag `optionalAuth` with its audiences.** Change the effect to
   `{ kind: 'auth-optional', audiences }`. Then every auth-bearing route has a
   known audience set.
2. **Emit an extension on every operation.** In `createAppRoute`, write
   `x-voxpop-audiences`:
   - `['creator', 'api']`, copied from the `auth-required` or `auth-optional`
     effect;
   - `['anonymous']` when the route has no auth effect and declares
     `security: []`;
   - a **build error** when a route has neither. That replaces today's "absence
     means anonymous" with "absence is a bug".
3. **Derive `security` from the same effect**, so it can no longer be
   hand-written wrong:
   - `auth-required`: `[{ <scheme for each audience>: [] }]`;
   - `auth-optional`: `[{}, { … }]`;
   - none: `[]`, opted into explicitly.

   The fixes in this PR become derivations, and the contract test's pinned
   lists become assertions about the derivation.
4. **One scheme per credential, not per transport.** Keep `bearerAuth`
   internally. In the public document, publish a single `apiToken` scheme
   (`http`/`bearer`) whose description says "the `accessToken` from
   `POST /api/v1/auth/token`; valid 15 minutes".

```ts
// lib/openapi-route.ts — the shape of the change, not final code
const auth = effects.find(isAuthEffect);            // required | optional
const audiences = auth ? auth.audiences
    : isExplicitlyPublic(config) ? ['anonymous']
    : fail(`${config.operationId}: no auth middleware and no security: []`);
return createRoute({
    ...config,
    security: config.security ?? securityFor(auth),
    'x-voxpop-audiences': audiences,
    responses: { ...derivedResponses(config.middleware), ...config.responses },
});
```

`@hono/zod-openapi` passes unknown `x-` keys on a route config through to the
operation object (zod-to-openapi's `RouteConfig` allows specification
extensions). This should be confirmed in the spike, with a contract-test
assertion so a library upgrade cannot silently drop it.

### Step 2: emit a filtered document

`scripts/emit-openapi.ts` writes a second file, `openapi.public.json`, beside
`openapi.json`:

- keep operations where `x-voxpop-audiences` includes `api`, plus anonymous
  operations with `x-voxpop-public: true`. That flag is the second explicit
  opt-in, for `exchangeApiKey` and the `/media/{token}` route the export links
  point at. A contract test asserts it appears **only** on anonymous routes: an
  authenticated route can get in only through its audience, never by flag;
- replace `info` (title "Vox Pop API", the public description, the contract
  version), keep only the production server, and keep only the tags still in
  use;
- prune components no kept operation references (walk the `$ref` graph);
- strip `x-voxpop-*` from the output.

Commit it, and check it in CI the same way as `openapi.json` (regenerate and
diff; add a row to `CLAUDE.md` § Generated files). A public contract change then
shows up as a diff to a file whose only purpose is the public contract, which is
the review signal this design is for.

**Rejected alternatives:**
- A hand-maintained `x-public: true` or a `Public` tag: two declarations that
  drift.
- A separate hand-written public spec: the same drift, more of it.
- Filtering by path prefix such as `/api/v1/public/*`: it moves URLs to encode
  a docs concern, and audience is per operation, not per prefix.

### Step 3: make "accepts `api`" cost what it should

Adding `'api'` to a route's audiences now publishes it. That is the point, and
it should come with a quality gate. The contract test already runs against the
emitted document, so extend it. For every operation whose audiences include
`api`, require:

- every response schema, at any depth, is a **named component**: no anonymous
  objects, and no `*Record`, `Antiphony*` or `Composed*` names;
- a `x-voxpop-public-description` (or a `publicDescription` field on the route
  config) with no internal vocabulary, checked against a denylist: `BFF`,
  `Antiphony`, `dashboard`, `apps/`, `specs/`, feature codes, collection names
  and vendor names. The internal `description` stays as it is for `/docs`, and
  the filter swaps it in;
- a declared `x-voxpop-error-codes` list, each code from the registry in B5;
- at least one response example;
- for writes, `Idempotency-Key`.

This makes a security decision ("may a script do this?") and a docs decision
("is this fit to publish?") one review, which is the coupling we want.

### Step 4: render it

`apps/public` gets `/developers`:

- the guides (embed widget, oEmbed, export walkthrough, authentication);
- a Scalar reference pointed at `openapi.public.json`, served as a static
  asset copied at build time or fetched from the BFF at `/openapi.public.json`.
  The pinned-CDN shell in `apps/vox-pop-api/src/lib/docs-page.ts` is the
  precedent: pin `SCALAR_VERSION`.

The internal `/docs` and `/openapi.json` stay as they are, and they stay the
reference for our own clients.

---

## Versioning and stability policy (proposal)

Adopt Antiphony's `specs/api-versioning.md` (in `bbthorson/antiphony`) nearly
verbatim. It is already the house style, and partners who use both will meet
the same rules.

1. **Two axes.** The URL major (`/api/v1`) changes only for a break that cannot
   be staged in place. The **contract version**, `info.version` of
   `openapi.public.json` and semver, tracks the shape within it.
2. **Only the public document is versioned.** The internal `openapi.json` keeps
   no stability promise; its description already says so for `/system/*`, and
   it should say so for the whole document. A change to an operation outside
   `openapi.public.json` never bumps the public version. A change inside it
   always gets classified.
3. **Pre-1.0 (start at `0.1.0`):** breaking change → minor, additive or
   clarification → patch. A **meaning-only** change counts as breaking (the
   Antiphony `0.4.0` precedent). At `1.0`, strict semver.
4. **One literal.** `OPENAPI_INFO.version` is the only place the number exists.
   The root `/` route imports it instead of repeating `'0.1.0'` (`app.ts:212`).
   `package.json` versions are a separate axis and may differ.
5. **CI makes the bump unforgettable.** A contract test fails when
   `openapi.public.json` differs from `master`'s copy but `info.version` does
   not. The bump becomes part of the diff instead of a checklist item.
6. **Changelog.** `apps/vox-pop-api/CHANGELOG.public.md`: one entry per contract
   version, breaking items marked **BREAKING**. The `/developers` site renders
   it.
7. **Deprecation.** Mark the operation or field `deprecated: true`, send
   `Deprecation` and `Sunset` headers from the route, and remove it no sooner
   than the next minor and **≥ 90 days** later once there are named external
   consumers. Before then, the 0.x rule applies.
8. **Upstream pin raises are contract reviews.** Raising the exact
   `@antiphony/shared` pin is already deliberate
   (`packages/shared/types/audio.contract.test.ts`). Under this policy, the
   `openapi.public.json` diff it produces is what gets classified. Making the
   public `Prompt` and `Reply` resources Vox Pop shapes rather than re-exports
   is what keeps that diff small.

**Stability tiers in the reference.** Each public operation carries
`x-stability: preview | stable`, rendered as a badge. `preview` operations may
break on a patch. Everything starts as `preview` and becomes `stable` only once
the step 3 gate passes.

---

## Phased plan

### Phase 0: done in this PR

See below. Metadata only: no route, path or wire shape changed.

### Phase 1: before publishing anything

The goal is a `/developers` page with a two-operation reference
(`exchangeApiKey`, `exportReplies`), plus `streamReplyDownload` as the
export's link target, all marked `preview`.

1. Steps 1 and 2 of the proposal: emit audiences, derive `security`, write and
   CI-check `openapi.public.json`.
2. The error-code registry, scoped to what those operations return:
   `invalid_api_key`, `audience_not_permitted`, `ACCOUNT_DISABLED`,
   `RATE_LIMITED` and the validation code. Pick **one** casing. Snake_case is
   what the two api-facing codes already use and what most public APIs expose.
   Map the old codes with aliases for one minor, since first-party clients may
   branch on them. Type `code` as an enum in the public document.
3. Public descriptions and examples for those operations.
4. The versioning policy (above) adopted, `CHANGELOG.public.md` started at
   `0.1.0`, and the single-literal fix.
5. Rate limits for `api` tokens keyed by uid (`customKey`), plus `RateLimit`
   and `Retry-After` headers on the 429, declared in the spec.
6. The `/developers` section: authentication, export walkthrough, oEmbed and
   embed guides, and the Scalar reference.

### Phase 2: the read surface partners actually want

1. Public `Prompt` and `Reply` resources (sketched above) as named components
   with no `*Record` or `Antiphony*` lineage. Served by new `api`-audience reads
   (list my prompts; list or get replies with transcript and scores) beside the
   UI routes, not by promoting them.
2. Uniform pagination for everything public: `{ items, nextCursor }`, opaque
   cursor, documented `limit` bounds and defaults.
3. Fix `ComposedReplyView.author` to a union of the two tiers, removing the
   raw cast at `composed-reply-view.ts:106`, and drop `aiSummary`/`aiLabels`.
   These are internal-contract changes, so they go in their own PR with their
   own openapi diff.
4. Step 3's quality gate turned on in the contract test.

### Phase 3: push, not poll

1. Webhooks: a `/webhooks` registration resource (`api` audience), signed
   payloads (HMAC with a per-endpoint secret, timestamp header), at-least-once
   delivery with retries, and the events `reply.created`,
   `reply.transcribed` and `reply.scored`. The last two follow the enrichment
   pipeline's own state transitions
   (`apps/vox-pop-api/src/lib/reply-enrichment.ts`). This needs a delivery queue,
   which the BFF does not have today. Design it separately.
2. Scoped keys (read-only vs. triage-write) once a write route is public. The
   `api` audience is one privilege tier today, and scopes are the natural next
   cut.

### Later, any time: internal hygiene (not public blockers)

- Path and method consistency (G3) for routes that will never be public, done
  only alongside other work on those routes, since each rename is a
  first-party client change.
- Move inline request schemas to one rule (G4): shared when a client imports
  them, local otherwise. Delete the stale `PromptSummaryViewSchema`.
- Give `/users/*` one router, or literal-first paths, to retire the
  ambiguous-pair list.
- Move to a Starlight site (the docs.antiphony.dev pattern) once the guides
  outgrow a section of `apps/public`.

---

## What this PR already fixed

Small, clearly safe metadata fixes. `openapi.json` is regenerated, and no route,
path or wire shape changed.

1. **Declared the `API keys` and `Exports` tags** in `OPENAPI_INFO.tags`
   (`app.ts`). Both were used by routes but undeclared, so they rendered
   unordered and without descriptions at the end of the reference.
2. **`security: []` on the four routes that take no credential**:
   `POST /auth/token`, `POST /auth/otp/send`, `POST /auth/otp/verify` and
   `GET /organizations/slug/{slug}/profile`. They were documented as requiring
   a bearer.
3. **New contract test:** every tag used is declared, and every declared tag is
   used. The `app.ts` comment called this gap "the check is this comment plus
   review".
4. The pinned list of public routes in `openapi-contract.test.ts` grows by those
   four, and the stale "49 `createRoute` definitions / only opt-out" comment in
   `app.ts` now points at the test.

No operationId fixes were needed: all 77 are present, unique and camelCase,
which the contract test already enforces.
