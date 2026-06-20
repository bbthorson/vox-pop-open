# Decoupling Migration

## Status

**Direction-document, not execution plan.** Vox Pop is pre-beta. This spec describes the target architecture and the phases required to reach it, without committing to dates. It exists so that day-to-day decisions (where to add a new service method, whether to reach for a Firebase-specific API) stay consistent with the long-term shape.

> **Note (2026-06):** Phases **4a** (core-api extraction), **4b** (open-source carve-out), and **4c** (AT Protocol prompt publishing MVP) have **shipped** — see [`docs/roadmap.md`](../docs/roadmap.md) for current phase status. The portability snapshot in the Phase 2 section below reflects pre-DI state and is kept for historical context; current port status lives in the `port-route-to-core-api` / `port-serverproxy-method` skills.

## End State

Three tiers:

| Tier | Role | Source |
| :--- | :--- | :--- |
| **Core** | Prompts, replies, users, auth, signed URLs. Owns the database. Exposes a public REST API. | Open source |
| **Hosted** | Transcription, denoising, scoring, SIP ingestion, future consumer products (voicemail replacement). Consumes events from core; writes results back via core's API. | **Permanently closed — this IS the product.** |
| **Clients** | `apps/embed` (iframe target), `apps/web` (dashboard + marketing), `apps/mobile` (iOS/Android). Pure API consumers of core. | `apps/embed` open; `apps/web` and `apps/mobile` closed for now. |

The dividing line between core and hosted: **core is the social layer** (who posted what, who is allowed to see it, how to serve the audio bytes). **Hosted is anything that turns audio into data or audio into the product surface.**

### Organizations — in open core

Organizations (multi-user teams with role-based membership, org-owned prompts, public org profile pages) are a **social-layer primitive**, not a paid product feature. They live in `@vox-pop/core` alongside users/prompts/replies and move to the public repo with the rest of core in Phase 4b.

Reasoning:
- `PromptRecord.orgId` is already first-class in the shared schema; fracturing the data model so core-only deployments can't express org-owned prompts would push complexity onto every self-hoster.
- The moat is the hosted AI tier (transcription, voice isolation, scoring, social video), not user-management primitives. Basic teams/groups are table-stakes for a social product.
- Industry pattern across open-core SaaS (Sentry, Mattermost, GitLab): basic team primitives are open; **advanced governance** is paid. Follow the same line here.

What stays proprietary around orgs: SSO/SAML, audit logs + retention, SCIM provisioning, advanced role matrix / custom roles, compliance features. These enrich — rather than replace — the open-core org primitives, and live in `packages/hosted/` when they're built.

**On AT Protocol**: AT Proto has no native org primitive; orgs are a Vox Pop app-specific extension. Same category as private replies — a social-layer concept the protocol doesn't model, accepted as federation-lossy if Phase 5 ever happens. Centralized deployments (including self-hosters) work fine; federated consumers would see the individual author and not the org association. Consistent with the existing "federation deferred indefinitely" posture.

Client-tier openness is deliberately staggered:
- **`apps/embed`** is open-source from Phase 4b. It's a reference iframe client — small surface, high value to contributors and self-hosters, no active product iteration. Carved out of `apps/web` during Phase 4b.
- **`apps/web`** (dashboard + marketing) stays closed for now. The dashboard is still the active product-iteration surface; open-sourcing too early freezes decisions that are still in motion. Revisit when it stabilizes.
- **`apps/mobile`** stays closed for now, same rationale. Reassess alongside the Kotlin-native-voicemail rearchitecture.
- **Long term**, all three client apps' interfaces are open-sourceable. Only the hosted enrichment services are *permanently* proprietary.

## Self-Hostability Commitment

The core is intended to be **truly self-hostable** — a contributor can run it on their own infrastructure without GCP. This is the single most consequential constraint in this document; it rules out several otherwise-attractive choices (e.g., Firebase Data Connect as the data layer).

Concretely:

- Core code MUST NOT import from `firebase-admin`, `firebase/app`, or any Firebase SDK directly.
- All external dependencies flow through interfaces defined in core:
  - `PromptRepository`, `ReplyRepository`, `UserRepository` — data access (Firestore impl. ships as default; Postgres impl. is the canonical contributed alternative).
  - `TokenVerifier` — server-side auth (Firebase Admin impl. by default; generic OIDC impl. possible).
  - `BlobStore` — audio storage (Firebase Storage impl. by default; S3-compatible impl. possible).
  - `EventPublisher` — how core emits events for hosted enrichment to consume (Firestore triggers today; pub/sub or webhooks later).
- Hosted code has no such constraint and may use Firebase freely.
- Client-side has partial precedent: `TokenProvider` in `authenticated-client.ts` is already this pattern for auth.

## Packaging Strategy

**"Design as separate services, ship as a monorepo."**

Stay in a single repository (`vox-pop-simple`) for now, but establish the core/hosted boundary as a **workspace** boundary today. When the time comes to open-source, extraction is mechanical (`git subtree split` + CI/CD split), not a rewrite.

```
vox-pop-simple/              # private monorepo today
  apps/
    core-api/                # open — Hono HTTP service. Created in Phase 4a.
    embed/                   # open — iframe client (Vite + React). Created in Phase 4b.
    web/                     # closed — dashboard + marketing (Next.js).
    mobile/                  # closed — iOS/Android (Expo).
  packages/
    core/                    # open — service tier (no Firebase imports).
    embed-ui/                # open — shared UI components used by apps/embed and apps/web.
    hosted/                  # closed — enrichment tier (empty today; see functions/).
    shared/                  # open — types and Zod schemas.
  functions/                 # closed — current physical home of hosted; stays put in Phase 4.
```

Post-extraction (Phase 4b, via `git subtree split`):
- **Public repo** (e.g. `vox-pop-core`): `packages/core/`, `apps/core-api/`, `packages/embed-ui/`, `packages/shared/`, `apps/embed/`, `docs/`, GitHub Pages site.
- **Private repo** (stays `vox-pop-simple`): `apps/web/`, `apps/mobile/`, `functions/` (or `packages/hosted/`). Consumes the public packages via workspace references (if the public repo is checked out locally — fastest inner loop) or as versioned dependencies published to GitHub Packages. **Exact strategy deferred to Phase 4b** — the right answer depends on whether lockstep changes between public and private code are frequent (favors workspace refs) or rare (favors versioned publish).

Enforcement:
- `packages/core/` has `firebase-admin` and `firebase/*` banned via ESLint `no-restricted-imports`.
- `packages/hosted/` imports from `packages/core/` only through its public `index.ts`.
- `packages/embed-ui/` has the same Firebase ban as core (it's open-source client code; must run against any core-compatible backend, not just Firebase Auth).
- Cross-boundary communication in-process today; via HTTP / pub/sub later.

## Interface Between Core and Hosted

Hosted services communicate with core through the same mechanisms an external hosted service would — even while they live in the same repo. This pays the "network-shaped" cost at the interface level so the actual network cutover is mechanical.

- **Hosted consumes core events** via `EventPublisher`. Firestore triggers today; pub/sub or webhooks when core is extracted.
- **Hosted writes results back via core's REST API**, not direct database access. Specifically: transcripts, scores, and denoised-audio URLs land via `POST /api/internal/enrichments/:replyId` rather than a Firestore write.
- **Hosted never imports from `packages/core/`** except through its published interface (types + public REST client).

## API Surface

Two REST surfaces, distinct purposes:

| Surface | Purpose | Audience | Stability |
| :--- | :--- | :--- | :--- |
| `/api/v1/*` | Public, versioned, documented (Swagger). | Web, mobile, embed, third-party clients, self-hosters. | Stable contract; breaking changes require a new version. |
| `/api/internal/*` | Internal tooling, admin endpoints, hosted-service callbacks. | Ops, admin UI, Cloud Functions. | No stability guarantee. |

This is distinct from auth: both surfaces can have authenticated and unauthenticated endpoints. The split is about **contract stability and audience**, not about whether a session cookie is present.

## PDS Alignment & Private Replies

The data model is already aligned with AT Protocol Lexicons ([lexicons/README.md](../lexicons/README.md)), and URIs are canonical (`at://<did>/<collection>/<id>`). This forward-compatibility is cheap to maintain.

However, **full AT Protocol federation is deferred indefinitely**. AT Protocol assumes records are public-by-default and signed; private replies break that model, and there is no settled upstream design for private records. Until that design matures, Vox Pop keeps storage and auth centralized per-deployment, and treats lexicon alignment as a compatibility insurance policy rather than an active federation plan.

## Phase 2 Portability Snapshot

Audit of the 15 service files in `apps/web/src/services/` (see audit methodology in the change history; re-run if services shift meaningfully). Each method categorized as **P** (pure data access — Firestore I/O only), **M** (mixed — data access plus Zod validation / hydration / transactions / business logic), **B** (pure business logic / orchestration — no direct Firestore), or **X** (external API — Twilio, RSS parser, Cloud Storage).

| File | Methods | P | M | B | X | Portability |
| :--- | ---: | ---: | ---: | ---: | ---: | :--- |
| `feeds.ts` | 14 | — | — | 14 | — | **Easy** — move as-is |
| `ivr/ivr-service.ts` | 5 | — | — | 5 | — | **Easy** — move as-is |
| `storage.ts` | 3 | — | — | 1 | 2 | **Easy** (different abstraction: storage provider) |
| `rss.ts` | 2 | — | — | 1 | 1 | **Easy** — external API |
| `ivr/lookup.ts`, `sms.ts`, `twilio-numbers.ts`, `adapters/twilio.ts` | 8 | — | — | 2 | 6 | **Easy** — external API |
| `prompts.ts` | 11 | 4 | 7 | — | — | **Medium** — Zod + hydration pattern |
| `organizations.ts` | 16 | 6 | 8 | 1 | — | **Medium** — Zod + hydration + batch writes |
| `ivr/forwarding.ts` | 6 | 1 | 5 | — | — | **Medium** — Firestore + Twilio mix |
| `replies.ts` | 10 | 4 | 4 | 2 | — | **Medium-Hard** — one transaction method |
| `users.ts` | 9 | 3 | 6 | — | — | **Hard** — transactions + Firebase Auth + circular with `promptService` |
| `hydration.ts` | 12 | — | 12 | — | — | **Hard** — embedded DataLoaders + direct Firestore reads |
| `auth-service.ts` | 10 | — | — | 10 | — | Out of scope (client-side) |

**Key takeaways:**

- **Bimodal, not gradient.** Half the services are already in Phase-2 shape (zero direct Firestore); half are deeply coupled. Very little middle ground.
- **`hydration.ts` is the keystone blocker.** Every "Medium" service calls hydration. Until hydration is DI-able, no Medium service can move cleanly. Good news: it already uses the DataLoader pattern internally, which is a natural DI seam.
- **Transactions are localized.** Only `users.updateUserProfile` and `replies.createReplyTransaction` use `runTransaction`. Those two methods are the gnarliest individual ports; everything else is single-doc or batched writes.
- **No custom-claims writes in service code.** Firebase custom claims are set at the API-route layer, not in services — which means `SessionVerifier` already covers the service-layer auth surface.
- **`feeds.ts` is the happy surprise.** 14 methods, zero Firestore. Pure orchestration. Already portable today.

**Recommended order if Phase 2 ever commits:**
1. Refactor `hydration.ts` to accept injected data loaders (largest single unlock).
2. Move the 8 "Easy" files to `packages/core/` — mechanical.
3. Move the 3 "Medium" files — cleans up once hydration is DI-able.
4. Tackle `users.ts` and `replies.ts` last, per-transaction-method.

**DI-ported as of Phase 2.5 bake** (zero Firebase imports in the service file; data access delegated to a `*-dependencies.ts` binding):

- `hydration.ts` — keystone port.
- `prompts.ts` — first Medium-tier port (template).
- `organizations.ts` — Task A, commit `3113056`.
- `replies.ts` — Task B, commit `61d96da`. Includes the first named-transaction dep method.
- `users.ts` — Task C, commit `631f961`. Firebase Auth abstracted; TDZ-safe circular-dep injection on `promptService` via lazy getter.

**Not yet ported** (still hold direct Firebase imports or external-API coupling): `feeds.ts` (pure orchestration but calls `userService` directly — see Task D), `storage.ts`, `rss.ts`, `ivr/*`, `sms.ts`, `twilio-numbers.ts`, `adapters/twilio.ts`. These are blocked on Task D (service-to-service DI) or are out of scope.

## What's Already Done

- **`serverProxy`** ([server-proxy.ts](../apps/web/src/lib/api/server-proxy.ts)) — the seam between Server Components and the service layer. Today it forwards; eventually it swaps to HTTP.
- **`TokenProvider`** ([authenticated-client.ts](../apps/web/src/lib/api/authenticated-client.ts)) — auth is already decoupled from Firebase on the client side.
- **Record/View/Codec separation** ([architecture.md](architecture.md)) — shapes are already defined in `packages/shared/`, which is the right place for them post-split.
- **Lexicon mapping** ([lexicons/README.md](../lexicons/README.md)) — data model is already AT-Proto-shaped.
- **`SessionVerifier` abstraction** ([session-verifier.ts](../apps/web/src/lib/auth/session-verifier.ts)) — Server Components and core code verify sessions through a portable interface rather than calling Firebase Admin directly. ESLint enforces no `firebase-admin` imports in Server Components.
- **`HydrationService` uses dependency injection** ([hydration.ts](../apps/web/src/services/hydration.ts), [hydration-dependencies.ts](../apps/web/src/services/hydration-dependencies.ts)) — the keystone data-access blocker. DataLoaders and Firestore queries live in a `HydrationDependencies` binding; the service itself has zero Firebase imports. This is the template for porting Medium-tier services.
- **`PromptService` uses dependency injection** ([prompts.ts](../apps/web/src/services/prompts.ts), [prompts-dependencies.ts](../apps/web/src/services/prompts-dependencies.ts)) — first Medium-tier service ported. All 11 methods now delegate to a `PromptDependencies` interface; Zod schema validation and logging stay in the service layer, data access lives in the dependency binding. Proves the hydration pattern generalizes to a "normal" business-logic service.
- **`OrganizationService` uses dependency injection** ([organizations.ts](../apps/web/src/services/organizations.ts), [organizations-dependencies.ts](../apps/web/src/services/organizations-dependencies.ts)) — Task A. 16 methods ported; the `createOrganization` batch write splits into sequential `saveOrganization` + `saveMember` calls (matches the `createPrompt` + `saveActivity` split). `acceptInvite` kept as orchestration, not a transaction — sequential service calls match the original non-atomic behavior. Commit: `3113056`.
- **`ReplyService` uses dependency injection** ([replies.ts](../apps/web/src/services/replies.ts), [replies-dependencies.ts](../apps/web/src/services/replies-dependencies.ts)) — Task B. The one atomic operation (`createReplyTransaction`) is collapsed into a single named dep method `createReplyWithCounterIncrement(reply, activity)` rather than exposing a generic `runTransaction`; the activity record travels with the reply so both write or neither writes. Legacy-`visibility` filter and Firestore `IN`-query chunking moved into the deps. Commit: `61d96da`.
- **`CoreServices` DI container for service-to-service calls** ([core-services.ts](../apps/web/src/services/core-services.ts), [core-services-firebase.ts](../apps/web/src/services/core-services-firebase.ts)) — Task D prototype. Pure type-only contract interfaces aggregated as a `CoreServices` object, injected into core-destined services via constructor. Proven out on `FeedService`, which previously imported five peer-service singletons directly; the class body now has zero runtime imports of peer services. Binding layer owns RSC `cache()` wrapping so contracts stay caching-agnostic.
- **`UserService` uses dependency injection** ([users.ts](../apps/web/src/services/users.ts), [users-dependencies.ts](../apps/web/src/services/users-dependencies.ts)) — Task C. Firebase Auth abstracted as a single narrow method `getPhoneNumbersForUids`. The handle-swap transaction is collapsed into `deps.updateUserProfile`, which internally performs the atomic claim/release. The circular dep on `promptService` is resolved via a **lazy getter pattern**: the constructor accepts an optional `PromptServiceLike` override, and the private `prompts` getter reads the module-level singleton at call time rather than at constructor-default-value time — the latter triggers the TDZ bug documented in "Module-load pitfall". Commit: `631f961`.
- **`@vox-pop/core` workspace live** ([packages/core/](../packages/core/)) — `package.json` intentionally excludes `firebase` and `firebase-admin`. Task E complete: houses all business-logic service definitions (feeds, rss, hydration, prompts, users, replies, organizations, storage), matching `*-dependencies.ts` interface files, and the `core-services.ts` DI container contracts. Apps/web consumes it via workspace symlink with tsconfig path mapping (`@vox-pop/core/*`). Firebase-wired bindings and singleton composition stay in `apps/web/`. ESLint boundary ([`packages/core/eslint.config.mjs`](../packages/core/eslint.config.mjs)) bans firebase / firebase-admin / `apps/web` imports.
- **`@vox-pop/hosted` workspace scaffolded** ([packages/hosted/](../packages/hosted/)) — structural home for the enrichment tier. Empty at Phase 2 landing; the AI pipeline physically lives in [`functions/`](../functions/) today and already carries zero `apps/web` imports. ESLint boundary bans `apps/web` / `apps/mobile` imports (firebase is allowed — the core/hosted asymmetry).
- **`EventPublisher` interface defined** ([packages/core/events/event-publisher.ts](../packages/core/events/event-publisher.ts)) — names the core→hosted event contract without committing to a transport. Default implementation is `noopEventPublisher` because today's topology fires enrichment events via Firestore triggers directly. Becomes load-bearing when Phase 4 (core extraction) or a second hosted subscriber forces the transport decision (pub/sub, webhooks, LISTEN/NOTIFY — the "Event mechanism post-Firestore" open question below).
- **REST-only (no Server Actions)** — all logic lives in `apps/web/src/app/api/*`, which is where it needs to be when core is extracted.
- **Versioned routes** — `/api/v1/` is already in place; `/api/` is already understood as internal tooling.

## Migration Phases

No dates. Each phase has explicit entry criteria.

### Phase 0 — Today

State: monorepo, in-process calls, seam exists via `serverProxy`. Core and hosted code are intermingled under `apps/web/`. Firebase imports appear throughout.

### Phase 1 — Close Service-Import Leaks

**Entry:** anytime. **Exit:** zero Server Components import from `services/*` directly; `serverProxy` surface covers every query currently made.

- Audit Server Components for direct `services/*` imports.
- Add any missing methods to `serverProxy`.
- Add ESLint rule banning `services/*` imports from Server Components.

### Phase 2 — Workspace Boundary

**Entry:** Phase 1 complete. **Exit:** `packages/core/` and `packages/hosted/` exist as separate workspaces; Firebase imports are restricted to `packages/hosted/` and infrastructure glue.

**Status: complete.**

Done:
- ✅ `packages/core/` workspace live — all in-scope business-logic services moved in (Task E).
- ✅ `packages/hosted/` workspace scaffolded ([packages/hosted/](../packages/hosted/)) — placeholder with README and ESLint boundary, mirroring the pre-Task-A shape of `packages/core/`.
- ✅ Interfaces defined:
  - `PromptRepository`, `ReplyRepository`, `UserRepository` → the `*-dependencies.ts` files in `packages/core/services/`.
  - `BlobStore` → [`packages/core/ports/storage-dependencies.ts`](../packages/core/ports/storage-dependencies.ts).
  - `TokenVerifier` → [`SessionVerifier`](../apps/web/src/lib/auth/session-verifier.ts); Firebase Admin impl default, generic OIDC possible. Same role under a different name.
  - `EventPublisher` → [`packages/core/events/event-publisher.ts`](../packages/core/events/event-publisher.ts). Named but not yet wired; `noopEventPublisher` is the current default, because today's topology fires events via Firestore triggers directly without an explicit `publish` call from core.
- ✅ ESLint boundary wired:
  - `packages/core/eslint.config.mjs` bans firebase, firebase-admin, and `apps/web` imports.
  - `packages/hosted/eslint.config.mjs` bans `apps/web` / `apps/mobile` imports (firebase is allowed — that's the core/hosted asymmetry).
  - Root `lint` script covers all three workspaces (web, core, hosted).

**Deferred — tracked but not Phase-2-blocking:**

Physical relocation of the AI pipeline (`functions/src/{services,triggers,callable}`) into `packages/hosted/`. `functions/` today already carries zero imports from `apps/web/` — it's architecturally the hosted tier, just at a non-canonical path. The spec's Phase 2 bullet "Move transcription/denoising/scoring into `packages/hosted/`" is a physical relocation that's sensitive to Firebase Functions deployment (note the `bundled-shared` indirection in `functions/package.json`). It's a focused follow-up task, not a Phase 2 blocker, and it naturally aligns with either Phase 4 (core extraction) or a future switch to Cloud Run.

### Phase 3 — HTTP Cutover (Flag-Gated)

**Status: complete (2026-04-21).** `SERVER_PROXY_TRANSPORT=http` is live in production; all 18 serverProxy methods route through HTTP. Four same-day follow-up fixes needed (#322–#325, see § Phase 3.1 step 6); production has been clean on build-012 since the last fix landed.

**Entry:** Phase 2 complete. **Exit:** `serverProxy` can be flipped from in-process to HTTP `fetch` via a deployment flag; staging runs in HTTP mode without regression.

#### Phase 3.0 — Endpoint Gap Fill (pre-flight)

A scoping pass on `serverProxy` ([`apps/web/src/lib/api/server-proxy.ts`](../apps/web/src/lib/api/server-proxy.ts)) turned up ~10 methods that had no 1:1 `/api/v1/*` endpoint — mostly aggregated profile payloads, public-profile prompts, and handle resolution. The pre-flight pass **built those endpoints first** so the actual flag-flip becomes pure plumbing.

Landed:
- ✅ `GET /api/v1/handles` — sitemap consumer
- ✅ `GET /api/v1/resolve/{handle}` — user-or-org resolution
- ✅ `GET /api/v1/users/{handle}/prompts` — public/owner-aware prompt list (accepts handle OR uid; service falls back)
- ✅ `GET /api/v1/users/{handle}/profile` — aggregated profile payload (covers both `getUserProfileData` and `getUserProfileDataByUid`)
- ✅ `GET /api/v1/users/me/organizations` — authenticated user's orgs
- ✅ `GET /api/v1/organizations/slug/{slug}` — org by slug
- ✅ `GET /api/v1/organizations/slug/{slug}/profile` — aggregated org-profile payload
- ✅ `GET /api/v1/organizations/{orgId}/prompts` — org-context prompts (member-only)
- ✅ `GET /api/v1/prompts/{promptId}/replies` — replies for a prompt with owner-aware projection. Author gets full `ReplyView[]` (with CRM fields `authorRating`/`authorTags`/`authorNotes`/`record.notes`/`listenerPhoneNumber`); everyone else gets `ReplyViewPublic[]` via `toReplyViewPublic`. Non-live prompts return `[]` for non-authors. Parity endpoint for `serverProxy.replies.getRepliesForPrompt` — accompanied by a serverProxy signature redesign from `(userId, prompt, recipient, options?)` to `(promptId, viewerUid, options?)`; orchestration (prompt lookup, recipient derivation) moved into the transport layer so in-process and HTTP behave identically.
- ✅ `GET /api/v1/prompts/{promptId}` — single prompt with owner-aware projection. Returns full `PromptView` to the owner, stripped `PromptViewPublic` to everyone else; non-live prompts 404 for non-owners. Parity endpoint for `serverProxy.prompts.getCachedPromptData`. Introduces the Record/View layering pattern to prompts (mirrors `ReplyViewPublic` / `toReplyViewPublic`). Older `/api/v1/prompts/public/{handle}/{promptId}` stays put for existing mobile callers; new RSC paths and HTTP transport use the single-id form.
- ✅ `GET /api/v1/users/{handle}` — single user profile, owner-aware. Self viewer gets the full `ProfileView` (incl. PII + settings); everyone else gets a `ProfileViewBasic`-shaped projection via `toProfileViewBasic`. Accepts handle or uid in the slot (service's UID fallback). Parity endpoint for `serverProxy.users.getCachedUserByUid`, `getCachedUserData`, and `getUserDataByUid` — one endpoint, three service methods. Previous prototype under this path used a non-canonical `{success, user, viewType}` shape and wasn't consumed by app code; restructured to the canonical `{success, data}` shape.
- ✅ `GET /api/v1/prompts/{promptId}/replies` — replies for a prompt with owner-aware projection. Author gets full `ReplyView[]` (with CRM fields `authorRating`/`authorTags`/`authorNotes`/`record.notes`/`listenerPhoneNumber`); everyone else gets `ReplyViewPublic[]` via `toReplyViewPublic`. Non-live prompts return `[]` for non-authors. Parity endpoint for `serverProxy.replies.getRepliesForPrompt` — accompanied by a serverProxy signature redesign from `(userId, prompt, recipient, options?)` to `(promptId, viewerUid, options?)`; orchestration (prompt lookup, recipient derivation) moved into the transport layer so in-process and HTTP behave identically.
- ✅ `GET /api/v1/people/list` — the authenticated viewer's `EnrichedReplier[]` (People / CRM view). Accepts optional `orgId` query param for org-scoped people lists. Auth-required. Parity endpoint for `serverProxy.feeds.getPeopleList`. Previous prototype under this path returned `{enrichedRepliers}` without the canonical envelope; restructured to `{success, data}` and wired the orgId query param (previously hardcoded to personal context).

Every new endpoint returns `{ success: true, data: <exact shape the serverProxy method returns> }` so the future HTTP impl is a pure deserialize. Happy-path + key-branch tests added for each. Docs extended in [`docs/API.md`](../docs/API.md).

#### Phase 3.1 — HTTP serverProxy impl (actual flag-flip)

- `serverProxy` gains an alternative implementation that calls `/api/v1/*` over HTTP.
- Flag (env var, e.g., `SERVER_PROXY_TRANSPORT=inprocess|http`) switches between implementations.
- Auth: Server Components forward the session cookie via the `Cookie:` header — same-origin call, so no CSRF/SameSite issues until Phase 4 splits the origin.
- Caching: React `cache()` wraps the fetch call instead of the service call — same mechanics.
- Staging runs HTTP mode; observe for latency, auth, and caching regressions before cutting over.

#### Phase 3.1 — Performance testing plan (must run, not optional)

Expected impact, from [the scoping analysis in the PR thread](#):

| Topology | Per-call overhead | Per-page (3–4 calls after React cache dedup) |
| :--- | :--- | :--- |
| In-process (today) | ~0ms | baseline |
| HTTP, same Next.js process (Phase 3.1) | +5–15ms | +30–60ms server render |
| HTTP, separate deployment same region (Phase 4) | +10–25ms | +60–100ms |
| HTTP, cross-region (Phase 4 misconfig) | +50–200ms | **+150–800ms — unacceptable** |

**The real risk isn't per-call overhead — it's waterfalls.** Every sequential serverProxy call compounds. Need to confirm no accidentally-serial chains hide behind the abstraction.

**Required before the flag-flip:**

1. ✅ **Pre-flip instrumentation.** Landed in PR #299 (`ed69857`). `withTiming(name, fn)` helper in [`apps/web/src/lib/api/server-proxy-timing.ts`](../apps/web/src/lib/api/server-proxy-timing.ts) wraps all 17 `serverProxy` methods and emits Winston log lines of the shape `[serverProxy] { method, durationMs, status, renderId }`. `renderId` is memoized per RSC render via React `cache()` so per-page aggregation groups correctly.

2. ✅ **Baseline captured.** Window: 2026-04-18T17:11Z → 2026-04-19T17:05Z (23h 54m). Cloud Logging query `jsonPayload.message = "[serverProxy]"` yielded **508 entries, 255 unique renders, 0 errors**. Per-method and per-render p95 rolled up using nearest-rank; renders classified by method composition.

   **Reliable baselines (n ≥ 30):**

   | Scope | n | p50 | **p95** | p99 | Source |
   |---|---:|---:|---:|---:|:---|
   | `feeds.getCachedHandleResolution` | 313 | 202ms | **744ms** | 1245ms | method |
   | `prompts.getCachedPromptData` | 171 | 60ms | **308ms** | 2217ms | method |
   | prompt-share-preview render total | 156 | 255ms | **1272ms** | 4543ms | renderId sum |
   | handle-only render total | 92 | 363ms | **1065ms** | 1480ms | renderId sum |
   | all renders pooled | 255 | 266ms | **1282ms** | 2024ms | renderId sum |

   **Coverage gap — undersampled or zero-traffic methods.** 7 methods observed with n < 30 (`getPeopleList`, `getPromptsForUser`, `getUserOrganizations`, `getCachedUserByUid`, `getCachedUserProfileData`, `getRepliesForPrompt`, `getPromptData`). 9 methods had zero traffic in the window (`getCachedOrgProfileData`, `getUserProfileDataByUid`, `getMembers`, `getOrganization`, `getOrganizationBySlug`, `getPromptsForOrgContext`, `getAllPublicHandles`, `getCachedUserData`, `getUserDataByUid`). Dashboard, org-profile, and full-prompt-page renders had insufficient samples to classify. Baseline is reliable only for the public handle→prompt flow.

   **Decision (2026-04-19): partial baseline is enough to unblock step 3 implementation. Hard thresholds below apply only to covered scopes; thresholds for the remaining methods/pages are locked during staging bake (step 3), not up front.** Route-level instrumentation is a follow-up — captured as an open cleanup, not blocking.

3. ✅ **Waterfall audit + parallelize.** Landed in PR #320. Grepped all RSC pages for sequential `await serverProxy.*`; only [`(public)/[handle]/[promptId]/page.tsx`](../apps/web/src/app/(public)/[handle]/[promptId]/page.tsx) had genuinely-parallelizable pairs (both `generateMetadata` and the page fn called `getCachedPromptData` + `getCachedHandleResolution` sequentially). Both wrapped in `Promise.all`. Other await pairs in `dashboard/page.tsx` and `(public)/[handle]/page.tsx` reviewed and left sequential (genuinely dependent).

4. ✅ **Flag flipped in production.** Landed in PR #321 (apphosting.yaml: `SERVER_PROXY_TRANSPORT=http`, RUNTIME availability only — in-process remains the correct default at build). Promoted in build-2026-04-21-007.

   **Staging bake skipped — solo-user rollout.** Vox Pop is pre-beta with one real user; a 24h staging bake with synthetic traffic would gate the flip on measurement of an audience that doesn't yet exist. The flip-and-debug approach replaced it: instrumentation + waterfall audit kept as prerequisites, but multi-cohort rollout and threshold-locking from staging were dropped as over-engineering for the deployment's scale. Rollback backstops (below) stayed as post-flip signals, with fix-forward as the escape valve when an issue surfaced under organic traffic. **Reconsider this stance if the user base grows beyond internal testing** — at that point, the full step 3 bake (synthetic traffic + p95 threshold-locking for the 16 undersampled methods) becomes necessary again.

5. ✅ **Rollback criteria — none triggered.** Production logs on build-012 (the final stabilized revision) show 142 `status: ok` serverProxy calls, zero errors, zero Schema-validation failures, zero CSP violations. Baseline thresholds stayed as the hard cap — none approached:
   - `feeds.getCachedHandleResolution` p95 cap: **774ms** (baseline 744ms + 30ms). Live: under cap.
   - `prompts.getCachedPromptData` p95 cap: **338ms** (baseline 308ms + 30ms). Live: under cap.
   - prompt-share-preview render total p95 cap: **1372ms** (baseline 1272ms + 100ms). Live: under cap.
   - handle-only render total p95 cap: **1165ms** (baseline 1065ms + 100ms). Live: under cap.
   - Auth regressions: none observed. Caching regressions: none observed.
   - For the 16 undersampled methods, thresholds were never formally locked — organic solo-user traffic was accepted as the bake signal, with fix-forward as the escape valve (used four times; see step 6).

6. ✅ **Gradual rollout: skipped.** Single-user audience made cohorting moot. Per-page route segments, cookie-based cohorts, and percentage flags were all considered and dropped as over-engineering (same reasoning as step 4 above — no audience to cohort). The one-env-var rollback in `apphosting.yaml` is the entire escape hatch — fast enough for a solo deployment. This also becomes necessary again if the user base grows.

   **Follow-up fixes needed after the flip** (all landed same day, 2026-04-21):
   - **#322** — `UserService.getUserData` preserved UID case on the fallback. Firebase Auth UIDs are case-sensitive; lowercasing broke the UID-fallback lookup. Latent before the flip (in-process never exercised the code path).
   - **#323** — `ProfileViewBasicSchema.bio` / `.displayName` widened to `.nullable().optional()`. Firestore stores `null` for empty, Zod's `.optional()` rejects null. Latent before the flip (no transport-layer Zod pre-flip).
   - **#324** — `ReplyRecordSchema.energyLevel` enum widened to include `'Neutral'` (Gemini output drift). `UserRecordSchema` strings widened nullable for defensive consistency. `AIAnalysisResult` type + Gemini prompt updated to match. Also fixes a silent `safeParse` failure at the hydration layer.
   - **#325** — CSP `connect-src` allows `https://apis.google.com`. Firebase Auth's popup resolver needs it; blocked fetch caused downstream React #418 hydration errors. Pre-existing CSP misconfiguration, surfaced by the flip.

   All four fixes were caught within minutes of the flip under organic traffic and fixed within the hour. The exercise validated the flip-and-debug approach for this scale.

**Carried-over cleanups** (small, not Phase-3-specific but tracked here rather than lost):

- ✅ FIRESTORE_GETALL_LIMIT chunking added to [firebasePromptDependencies.getRecordsByIds](../apps/web/src/services/prompts-dependencies.ts) and [firebaseReplyDependencies.getRepliesByIds](../apps/web/src/services/replies-dependencies.ts) for consistency with organizations-dependencies.ts and users-dependencies.ts.

### Phase 4 — Core Extraction

**Entry:** Phase 3 stable in production. **Exit:** core runs as its own deployment; hosted runs as a separate deployment; both can be deployed independently.

- Split core into a dedicated service: **`apps/core-api/` built with [Hono](https://hono.dev), deployed as a second Firebase App Hosting backend.** App Hosting has first-class Hono support, so we reuse the existing CI/CD, Cloud Logging, and `apphosting.yaml` patterns. Next.js is deliberately NOT used — core-api serves only JSON, no RSC/routing/rendering, and Next.js's runtime footprint (~100MB+) dwarfs Hono's (~15MB) for a service that does none of Next's work. Self-hosters can run the same Hono service on any Node-compatible target (Cloud Run, Docker, Cloudflare Workers, bare Node).
- Hosted remains as Cloud Functions (`functions/`). It stays physically put; relocation to `packages/hosted/` is deferred until hosted needs a different runtime (Cloud Run, GPU workloads, etc.).
- `apps/web`, `apps/mobile`, and the embed all become pure clients of core's HTTP API. All three stay in the private monorepo during Phase 4.
- **Phase 4b — open-source cut** (lands after Phase 4 stabilizes):
  - **License: MIT.** Applied to `apps/core-api/`, `packages/core/`, and `packages/shared/` in-tree before the split; the LICENSE files travel with the subtree and establish clear provenance on the public side from the first commit.
  - **Target repo: [github.com/bbthorson/vox-pop-core](https://github.com/bbthorson/vox-pop-core).** Personal account for now; can move to an org later if contributors materialize. Created by the first subtree split.
  - `git subtree split` extracts `apps/core-api/`, `packages/core/`, `packages/shared/` (and later `packages/embed-ui/` + `apps/embed/`) into the public repo. The split is one-way initially — public accepts PRs, private merges them back via `git subtree pull`.
  - `apps/embed/` is a Vite + React static app carved out of `apps/web/src/components/public/*`. Shared UI moves into `packages/embed-ui/` so `apps/web` keeps consuming it without being open-sourced. Landing in a follow-up 4b PR, not the initial carve-out.
  - `/api/oembed` stays with core as an API-tier JSON endpoint (it's discovery, not iframe content — the two are coupled by URL config, not shared code).
  - Companion **GitHub Pages site** on the public repo: landing page, API reference rendered from [`docs/openapi.yaml`](../docs/openapi.yaml) (via Redoc or Swagger UI), embed how-to + code samples, contributor docs.
- Closed-source tiers (staying in the private monorepo):
  - `apps/web` — dashboard + marketing. Open-source deferred until the dashboard stabilizes.
  - `apps/mobile` — same rationale; reassess alongside the Kotlin-voicemail rearchitecture.
  - `functions/` — **permanently proprietary**. This is the product (transcription, voice isolation, scoring, social video).
- **Preserve during Phase 4** so Phase 4b stays mechanical:
  - Keep public docs in plain markdown under `docs/` (don't re-home them into `apps/web/src/app/docs` as MDX).
  - Move /api/oembed (preserving its top-level path) to the core-api service alongside the /api/v1/* route tree.
  - When touching `apps/web/src/components/public/*`, avoid adding deep `apps/web` couplings (dashboard-specific hooks, closed-tier state). Stronger guardrail: pass all impure dependencies (API clients, auth state, navigation) in via **props or a generic context defined inside the component file itself** — so the component's interface is portable to `packages/embed-ui/` without importing `apps/web` hooks.
- **Post-4a follow-ups** (named but not blocking — clean up once core-api is stable):
  - **Split service accounts.** core-api and apps/web currently share `ADMIN_SERVICE_ACCOUNT_JSON`. Post-flip, split into two Firebase service accounts with narrower IAM scopes (core-api: Firestore + Firebase Auth read/write; apps/web: session-cookie verify only). Smaller blast radius per compromise; independent rotation; cleaner audit trail.
  - **Split rate-limit Firestore collections.** Both backends currently write to the same `rate_limits` collection keyed by IP, so a burst on one deployment's origin affects the other. Post-flip, give each backend its own collection for independent limits and separable observability.
  - **CSP per origin.** core-api gets a narrower CSP than apps/web (API-tier: no inline scripts, no third-party embeds). Cloning apps/web's policy verbatim is too permissive; tighten after the flip proves stable.
  - **Migrate apps/web from Winston to pino.** core-api uses pino from its first real-endpoint PR; apps/web keeps Winston today but should migrate for server-side structured-logging consistency. Not urgent (Winston works); worth doing before external contributors arrive.
  - **Mobile observability.** `apps/mobile` logging is currently `console`. Wire up Sentry or Crashlytics with structured breadcrumbs when mobile iteration resumes. Separate from the pino migration — React Native's logging story is fundamentally different from server-side Node.

### Post-4a — Apps/web Firebase Purge (Complete)

**Status: complete (2026-05-23).** The full `firebase-admin` purge out of
`apps/web` shipped across ~6 sequenced PRs (strangler cleanup → PR-A/B/D org &
user writes → PR-E telephony extraction → PR-F1/F2/F3a/F3b rate-limit, atproto,
session-verifier, and session-cookie migrations). `apps/web/src/services/*` is
gone; `firebase-admin` is out of `apps/web`'s `dependencies` and unreachable
from production code (an ESLint `no-restricted-imports` rule guards regressions).

The full per-PR sequencing record — useful for operators and self-hosters who
want to understand *how* the purge was staged — lives in
[`docs/phase-4a-execution.md`](../docs/phase-4a-execution.md).

### Phase 5 — AT Protocol Federation (Deferred)

**Entry:** upstream AT Protocol ecosystem settles a private-record design that works for Vox Pop's reply semantics. **Exit:** N/A — this is speculative.

## Open Questions

These are deliberately unresolved. The spec should be updated when they're decided.

- **Database portability target.** Postgres is the obvious canonical alternative to Firestore, but which library (pg, Prisma, Drizzle, Kysely)? Decision deferred until someone actually writes the second implementation.
- **Event mechanism post-Firestore.** Firestore triggers work today. For self-hosters on Postgres, the options are webhook callbacks, pub/sub via NATS/Redis, or a LISTEN/NOTIFY abstraction. Decision deferred.
- **Licensing.** ~~Open-core projects vary from MIT (Sentry) to AGPL (Mattermost) to source-available-only (BSL). Needs its own decision, ideally before the first external contributor.~~ **Resolved (2026-04-24): MIT.** Applied to `apps/core-api/`, `packages/core/`, `packages/shared/`, and the repo root. Rationale: permissive license matches the monetization model (hosted service, not license fees) and lowers the friction for self-hosters and companies evaluating the core. Public repo: [github.com/bbthorson/vox-pop-core](https://github.com/bbthorson/vox-pop-core) (created during the 4b carve-out).
- **Mobile app openness.** ~~`apps/mobile` is currently in the monorepo. Open-source alongside core, keep closed, or split its own repo? Not urgent; decide when core is extracted.~~ **Resolved (2026-04-23): `apps/mobile` stays closed for now**, in the private monorepo alongside `apps/web`. Same rationale: product iteration is still active, so open-sourcing would freeze decisions that are in motion. Long-term target is open — revisit after the Kotlin-native-voicemail rearchitecture settles. See the End State table for the per-client openness map.
- **RSS feed output.** Today `(public)/feeds/[handle]/rss/route.ts` renders RSS as a Route Handler backed by direct service calls. Whether this stays a render-layer concern or becomes a core API concern (or a separate feed service) depends on where podcast strategy lands — distribution-only, ingestion-only, or both.
- **Billing and entitlement enforcement.** Core doesn't know about paid tiers. Hosted does. Where exactly does a "this feature requires a hosted subscription" check live? Likely in hosted's enrichment subscriber, rejecting work for accounts without entitlements — but needs a concrete design.
- **Service-to-service dependency injection (Phase 2.5).** ~~Needs a design pass before file moves can begin.~~ **Resolved**: the `CoreServices` DI container pattern is prototyped on `feeds.ts` and retrofitted into `hydration-dependencies.ts` and `prompts.ts`. See [`docs/phase-4a-execution.md`](../docs/phase-4a-execution.md) § Task D.

## Resumption Playbook — Complete

The task-by-task playbook for the DI refactor and the `packages/core` file
moves (Tasks A–E) is **done**. The full record — per-task scope, the
`CoreServices` DI-container pattern, and the **Module-load pitfall** (still-live
guidance for anyone touching the service layer: never reference a sibling-module
singleton in a default constructor parameter; use a lazy getter) — lives in
[`docs/phase-4a-execution.md`](../docs/phase-4a-execution.md).
