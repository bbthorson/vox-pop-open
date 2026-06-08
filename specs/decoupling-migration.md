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

### Post-4a — Apps/web Firebase Purge Roadmap (Complete)

**Status: complete (2026-05-23).** All ~6 sequenced PRs shipped. `apps/web/src/services/*` is gone; `firebase-admin` is out of `apps/web/package.json`'s `dependencies` and unreachable from production code paths. The remaining dev/test routes use dynamic imports gated by `NODE_ENV !== 'production'`; an ESLint `no-restricted-imports` rule enforces the ban on new code.

The narrative below preserves the per-PR record for future operators and
self-hosters who want to understand how the migration was sequenced. The
Phase 1 strangler (PR #411) moved every `serverProxy` method onto
`httpImpl` → core-api. The follow-up purge of `apps/web/src/services/*`
and `firebase-admin` then ran as the following sequenced PRs:

- **(this PR — Strangler Cleanup)** — Extract the `InprocessImpl` type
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

**Two small wrap-ups followed PR-F3b stage 5 as separate PRs** (open
at the time this spec edit was written; status to be updated on
merge):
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
- **Service-to-service dependency injection (Phase 2.5).** ~~Needs a design pass before file moves can begin.~~ **Resolved**: the `CoreServices` DI container pattern is prototyped on `feeds.ts` and retrofitted into `hydration-dependencies.ts` and `prompts.ts`. See Task D.

## Resumption Playbook

A step-by-step guide for continuing the migration. Each task is self-contained — pick one, execute, verify, stop.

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

**Task E is now underway** — E.1 done, E.2 (storage/rss) and E.3 (hydration + ported Medium/Hard services) remain.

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
- **RSS route handler.** Blocked on podcast strategy decision (see Open Questions).
- **`auth-service.ts`.** Client-side only. Not in Phase 2 scope.

### Module-load pitfall (learned the hard way)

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
