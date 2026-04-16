# Decoupling Migration

## Status

**Direction-document, not execution plan.** Vox Pop is pre-beta. This spec describes the target architecture and the phases required to reach it, without committing to dates. It exists so that day-to-day decisions (where to add a new service method, whether to reach for a Firebase-specific API) stay consistent with the long-term shape.

## End State

Three tiers:

| Tier | Role | Source |
| :--- | :--- | :--- |
| **Core** | Prompts, replies, users, auth, signed URLs. Owns the database. Exposes a public REST API. | Open source |
| **Hosted** | Transcription, denoising, scoring, SIP ingestion, future consumer products (voicemail replacement). Consumes events from core; writes results back via core's API. | Closed source |
| **Clients** | `apps/web`, `apps/mobile`, embed widget. Pure API consumers of core. | Mixed (web/embed open, mobile TBD) |

The dividing line between core and hosted: **core is the social layer** (who posted what, who is allowed to see it, how to serve the audio bytes). **Hosted is anything that turns audio into data or audio into the product surface.**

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
vox-pop-simple/
  apps/
    web/          # client
    mobile/       # client
  packages/
    core/         # open-core service (no Firebase imports)
    hosted/       # closed enrichment service (Firebase OK)
    shared/       # types/schemas both sides agree on
```

Enforcement:
- `packages/core/` has `firebase-admin` and `firebase/*` banned via ESLint `no-restricted-imports`.
- `packages/hosted/` imports from `packages/core/` only through its public `index.ts`.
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

The data model is already aligned with AT Protocol Lexicons ([lexicons.md](lexicons.md)), and URIs are canonical (`at://<did>/<collection>/<id>`). This forward-compatibility is cheap to maintain.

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

## What's Already Done

- **`serverProxy`** ([server-proxy.ts](../apps/web/src/lib/api/server-proxy.ts)) — the seam between Server Components and the service layer. Today it forwards; eventually it swaps to HTTP.
- **`TokenProvider`** ([authenticated-client.ts](../apps/web/src/lib/api/authenticated-client.ts)) — auth is already decoupled from Firebase on the client side.
- **Record/View/Codec separation** ([architecture.md](architecture.md)) — shapes are already defined in `packages/shared/`, which is the right place for them post-split.
- **Lexicon mapping** ([lexicons.md](lexicons.md)) — data model is already AT-Proto-shaped.
- **`SessionVerifier` abstraction** ([session-verifier.ts](../apps/web/src/lib/auth/session-verifier.ts)) — Server Components and core code verify sessions through a portable interface rather than calling Firebase Admin directly. ESLint enforces no `firebase-admin` imports in Server Components.
- **`HydrationService` uses dependency injection** ([hydration.ts](../apps/web/src/services/hydration.ts), [hydration-dependencies.ts](../apps/web/src/services/hydration-dependencies.ts)) — the keystone data-access blocker. DataLoaders and Firestore queries live in a `HydrationDependencies` binding; the service itself has zero Firebase imports. This is the template for porting Medium-tier services.
- **`PromptService` uses dependency injection** ([prompts.ts](../apps/web/src/services/prompts.ts), [prompts-dependencies.ts](../apps/web/src/services/prompts-dependencies.ts)) — first Medium-tier service ported. All 11 methods now delegate to a `PromptDependencies` interface; Zod schema validation and logging stay in the service layer, data access lives in the dependency binding. Proves the hydration pattern generalizes to a "normal" business-logic service.
- **`@vox-pop/core` workspace scaffolded** ([packages/core/](../packages/core/)) — empty, with `package.json` that intentionally excludes `firebase` and `firebase-admin`. Structural home for code that migrates during Phase 2.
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

- Introduce `packages/core/` and `packages/hosted/` workspaces.
- Define the interfaces (`PromptRepository`, `ReplyRepository`, `UserRepository`, `TokenVerifier`, `BlobStore`, `EventPublisher`).
- Move service code into `packages/core/`, keeping Firebase implementations as the default bindings.
- Move transcription/denoising/scoring into `packages/hosted/`.
- Wire up the ESLint `no-restricted-imports` rules that enforce the boundary.

### Phase 3 — HTTP Cutover (Flag-Gated)

**Entry:** Phase 2 complete. **Exit:** `serverProxy` can be flipped from in-process to HTTP `fetch` via a deployment flag; staging runs in HTTP mode without regression.

- `serverProxy` gains an alternative implementation that calls `/api/v1/*` over HTTP.
- Flag (env var) switches between implementations.
- Staging runs HTTP mode; observe for latency, auth, and caching regressions before cutting over.

### Phase 4 — Core Extraction

**Entry:** Phase 3 stable in production. **Exit:** core runs as its own deployment; hosted runs as a separate deployment; both can be deployed independently.

- Split core into a dedicated service (Cloud Run, separate Next.js API-only app, or equivalent).
- Hosted remains as Cloud Functions (or migrates to its own service).
- `apps/web` becomes a pure client of core's public API.
- When ready, `git subtree split` core into its own public repo.

### Phase 5 — AT Protocol Federation (Deferred)

**Entry:** upstream AT Protocol ecosystem settles a private-record design that works for Vox Pop's reply semantics. **Exit:** N/A — this is speculative.

## Open Questions

These are deliberately unresolved. The spec should be updated when they're decided.

- **Database portability target.** Postgres is the obvious canonical alternative to Firestore, but which library (pg, Prisma, Drizzle, Kysely)? Decision deferred until someone actually writes the second implementation.
- **Event mechanism post-Firestore.** Firestore triggers work today. For self-hosters on Postgres, the options are webhook callbacks, pub/sub via NATS/Redis, or a LISTEN/NOTIFY abstraction. Decision deferred.
- **Licensing.** Open-core projects vary from MIT (Sentry) to AGPL (Mattermost) to source-available-only (BSL). Needs its own decision, ideally before the first external contributor.
- **Mobile app openness.** `apps/mobile` is currently in the monorepo. Open-source alongside core, keep closed, or split its own repo? Not urgent; decide when core is extracted.
- **RSS feed output.** Today `(public)/feeds/[handle]/rss/route.ts` renders RSS as a Route Handler backed by direct service calls. Whether this stays a render-layer concern or becomes a core API concern (or a separate feed service) depends on where podcast strategy lands — distribution-only, ingestion-only, or both.
- **Billing and entitlement enforcement.** Core doesn't know about paid tiers. Hosted does. Where exactly does a "this feature requires a hosted subscription" check live? Likely in hosted's enrichment subscriber, rejecting work for accounts without entitlements — but needs a concrete design.
