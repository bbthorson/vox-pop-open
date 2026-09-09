# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Vox Pop is an engagement and productivity tool for content creators and podcasters. It enables creators to capture high-quality audio responses from their audience.

**Tech Stack:**
*   **App API (BFF):** Hono (`apps/vox-pop-api`) as a **Cloudflare Worker** (`main: src/worker.ts`, `apps/vox-pop-api/wrangler.jsonc` — there is no Dockerfile and no Cloud Run service); serves `/api/v1/*` for apps/web RSC + apps/public + apps/embed + apps/telephony. It's the **app-layer composition service**: it owns Vox Pop app data (connectors, orgs, screening, notifications, per-post/per-reply app-enrichment) in **Neon Postgres**, and calls the **Antiphony platform** (`api.antiphony.dev`) over HTTP for the canonical audio posts/replies/audio blobs. Spec: `specs/archive/vox-pop-bff.md`.
    *   **⚠️ `apps/core-api` + `packages/core` were DELETED in Stream 4 E2 (2026-07-14).** The open-core protocol/platform lives in the standalone [`bbthorson/antiphony`](https://github.com/bbthorson/antiphony) repo (deployed at `api.antiphony.dev`; `@antiphony/shared` published on npm) — **that repo is authoritative** for protocol/lexicon/platform work. Nothing in *this* repo calls the old `vox-pop-core-api` backend anymore, and the deployed backend has been **deleted in Firebase** — the ops decommission is complete.
*   **Frontend (Web):** Next.js (App Router), React, Tailwind CSS, Shadcn/UI (`apps/web`). Pure HTTP client of the BFF via `serverProxy` (RSC, `VOXPOP_API_BASE_URL`) and `authenticatedApi` (browser, `NEXT_PUBLIC_VOXPOP_API_BASE_URL`).
*   **BFF client (`packages/bff-client`, `@vox-pop/bff-client`):** the web tier's shared HTTP plumbing — `serverProxy` (RSC), the browser `client`, jose session verification, wire→view adapters, and the route helpers apps/web's remaining same-origin routes use. A **library, never deployed**; consumed from source by `apps/web`, `apps/public`, and `packages/web-auth`. Not to be confused with `@vox-pop/api` (`apps/vox-pop-api`), which is the deployed BFF this package *calls* — one is the server, one is the client. Renamed from `@vox-pop/web-api` on 2026-08-14 because that name read like a second API.
*   **Frontend (Mobile):** `apps/mobile` — Expo consumer call-app (async voicemail + self-grooming contacts CRM), local-first op-sqlite core. The prior Expo app was removed 2026-06; the greenfield rebuild that replaced it (PR #748) is now **well past its Phase-0 scaffold** — sync flush *and* pull, all three tabs, recording, playback, push, settings and prompt sharing are wired. What is still open is `expo-contacts` import, the screening allowlist, and the sync engine's `screening` flush branch — all consumer-app features with no apps/web counterpart. See `apps/mobile/README.md` § What is built vs. TODO and `specs/future/mobile-app.md`.
*   **Backend services:** **Neon Postgres** for app data, **Cloudflare R2** for blobs, **FCM** for push. Firebase is gone from the BFF — `firebase-admin` is banned by ESLint and does not run on workerd. **No Cloud Functions** either (`functions/` was deleted 2026-08-15).
*   **AI:** Gemini 3.1 Flash (`gemini-3.1-flash-lite-preview`, overridable via `GEMINI_MODEL`) in the Hono BFF (`apps/vox-pop-api`). Handles sentiment analysis, AI summaries, energy/engagement scoring, and tagging — **not transcription.** *Antiphony provides transcription as a service* (its `transcribe` stage, on an ElevenLabs adapter); the BFF opts a post in, reads `embed.transcript`, and scores it. See the boundary rule under Architecture.
*   **Testing:** Vitest, Playwright.
*   **Operations:** pino (`apps/vox-pop-api`); Winston (`apps/web` — migrating to pino). Postgres-backed rate limiting (`apps/vox-pop-api/src/adapters/outbound/postgres/rate-limit-store.ts`).
*   **Validation:** Zod — shared schemas in `packages/shared` (`@vox-pop/shared`: records, views, request codecs) consumed by the BFF and web. Not to be confused with the upstream `@antiphony/shared` on npm, which is the platform's protocol contract only; this workspace package was renamed off that name so the two can coexist — and since 2026-09-05 they do: `types/audio.ts` and `types/blob.ts` re-export the upstream contract rather than copying it (pinned exactly at `0.5.0`; see `specs/antiphony-contract-adoption.md`). Everything else in `packages/shared` is app-layer and stays.

---

## Commands

**Install:** `npm install`

**Dev servers:**
```bash
npm run dev:stack                               # full stack: migrate + seed + BFF + web (preferred)
npm run doctor                                  # preflight: Node 22, free ports

# Individual pieces (see docs/local-dev.md):
npm run dev                                     # apps/web — http://localhost:3000
DATABASE_URL='pglite://./.pglite/dev' PORT=8091 VOXPOP_USE_EMULATOR=true npm run dev -w @vox-pop/api
npm run seed:dev -w @vox-pop/api                # migrate + seed the local database
```
Requires Node 22 (not 25 — breaks the tsx dev runner) and **nothing else** — no
JDK, no emulators, no cloud account. `dev:stack` points `DATABASE_URL` at an
in-process PGlite database (`apps/vox-pop-api/src/lib/pglite-driver.ts`); export
your own `DATABASE_URL` to run against a Neon branch instead. The BFF runs on
:8091. Dev config is committed at `apps/web/.env.development`.

**Tests:**
```bash
npm run test                                    # every workspace suite (what CI runs)
npm run test -w @vox-pop/web                    # all web tests
npm run test -w @vox-pop/api                    # all BFF tests
npm run test -w @vox-pop/bff-client                # serverProxy / client / transport
npm run test -w @vox-pop/web -- src/path/to/foo.test.ts   # single file
npm run test:e2e -w @vox-pop/web                # Playwright e2e
```

**Type checking & lint:**
```bash
npm run typecheck                               # all workspaces
npm run lint                                    # all workspaces
npm run lint -w @vox-pop/api                    # single workspace
```

**Regenerating checked-in build products — CI fails if either is stale:**
```bash
npm run openapi -w @vox-pop/api                 # after ANY BFF route/schema change
npm install                                     # after ANY package.json dependency change
```

**Other:**
```bash
npm run seed:dev -w @vox-pop/api                # migrate + seed the local dev database
```

### Two generated files CI will fail you on

Both are committed artifacts derived from source, and both are checked by a job
that compares the regenerated file to the committed one. Neither `npm run
typecheck`, `npm run lint`, `npm run test` nor `npm run build` catches either —
they all pass with the file stale, which is exactly how it gets missed.

**1. `apps/vox-pop-api/openapi.json` — the API documentation.**
CI runs `npm run openapi:check -w @vox-pop/api`, which is `emit-openapi.ts &&
git diff --exit-code -- openapi.json`. **Any** change to a BFF route or to a
schema a route references regenerates this file, including changes that look
purely internal: adding a field to a response schema, extending a shared Zod
schema, renaming an `operationId`. Run `npm run openapi -w @vox-pop/api` and
commit the result in the same commit as the change that caused it.

**2. `package-lock.json` — after editing any `package.json`.**
Cloudflare Workers Builds deploys `apps/embed`, `apps/telephony` and the BFF
with a scoped `npm ci --workspace=<app>`, and **`npm ci` fails hard when
`package.json` and `package-lock.json` disagree** — it does not resolve, it
refuses. So hand-adding a dependency and committing without running `npm
install` breaks the Cloudflare build while every local check stays green (local
runs use the already-installed `node_modules`, which is why nothing catches it).

`npm run build` does not cover this either, and does not cover much: it builds
**one** workspace, `VOXPOP_BUILD_WORKSPACE` or `web` by default. To check the
app you actually touched, name it — `npm run build -w @vox-pop/embed`. To
reproduce a Workers Build, run its own `build:cf` script, which builds only that
app's package subset (`build:packages:embed` is design-tokens + brand-ui, NOT
`@vox-pop/shared`).

---

## Architecture

### Topology

| Tier | Deployable | Role |
|------|-----------|------|
| **Platform** | Antiphony (`api.antiphony.dev`, **separate repo** `bbthorson/antiphony`) | Canonical audio posts/replies/blobs, the atproto lexicon layer. Called by the BFF over HTTP. Not in this repo. |
| **App API (BFF)** | `apps/vox-pop-api/` (Hono on a **Cloudflare Worker**) | App-layer composition: owns Vox Pop app data + app-enrichment in **Neon Postgres**, fronts the platform for canonical records. The single API origin for every client below. |
| **Hosted** | `apps/telephony/` (**Cloudflare Worker**, `telephony.voxpop.audio`) | The SIP/telephony channel adapter. Its Cloud Run service was **deleted 2026-08-19** — the Worker is the only thing Twilio reaches, and there is no rollback deployable. **`functions/` is gone** (deleted 2026-08-15); AI enrichment runs pull-first inside the BFF, and there are no Firestore triggers left. **`apps/audio-rendition/` is gone too** — the ffmpeg transcoder moved to Antiphony, which serves mp3 renditions from its own audio route; nothing in this repo transcodes any more. |
| **Clients** | `apps/web/`, `apps/public/` (absorbed the former `apps/marketing/` in #791), `apps/embed/`, `apps/mobile/` | UI surfaces; pure HTTP consumers of the BFF. |

### What belongs to Antiphony vs. to us

**Antiphony owns the audio: it stores the files, and it *provides the services
that produce the metadata about them* — transcription, denoise, trim, waveform.
Services that connect to it — Vox Pop is one of several possible — own the app
layer.**

It is a processing platform, not a bucket. Transcription in particular is a
service Antiphony offers (`transcribe` stage, ElevenLabs adapter), which is why
nothing downstream should be transcribing: ask Antiphony and read the result.
The same will be true of mp3 renditions once antiphony#78 lands.

The test: *is this a fact about the audio bytes, or a fact about how an audience
behaved toward them?*

| Antiphony — stores it, or runs the service that derives it | Vox Pop (this repo) |
|---|---|
| The blob; CID, mime type, duration | Listens, likes, plays, shares |
| **Transcription** and waveform analysis | Sentiment, energy/engagement scores, summaries, tags |
| Denoise, trim, and mp3 renditions | Screening, notifications, connectors, orgs |
| Processing stage state (`embed.processing`) | Per-post / per-reply app enrichment |

A transcript is a fact about the bytes, so Antiphony's service produces it. A
sentiment score *derived from* that transcript is a product judgement, so we
make it. That is why `lib/reply-enrichment.ts` reads `embed.transcript` and
`embed.processing.transcribe` rather than transcribing — the transcript is
requested from Antiphony and consumed, never recomputed here.

**When adding an enrichment, decide the side before writing it.** The pull is
always to put it wherever it is cheapest to compute. The question is whether a
*different* app built on Antiphony would want the same value: if yes, it is file
metadata, and the work belongs upstream as an Antiphony service rather than here.

### BFF Hexagonal Structure

```
apps/vox-pop-api/src/
  adapters/
    inbound/rest/        # Hono route handlers — one file per resource group
                         #   (e.g. users-me.ts, prompts.ts, replies.ts, system-*.ts)
    outbound/postgres/   # Neon-wired bindings (app data + app-enrichment, rate limits)
    outbound/r2/         # Cloudflare R2 blob storage
    outbound/fcm/        # push
    outbound/memory/     # in-memory fakes used by the test suite
  lib/                   # antiphony-client (HTTP to the platform), auth, idempotency,
                         #   composed-reply-view, prompt-ownership, error-envelope, …
  middleware/            # Hono middleware (auth, rate-limit, request-id)
packages/hosted/         # App-layer domain services (organizations, screening, …)
packages/shared/         # @vox-pop/shared — schemas mirroring the platform + app layer
  types/records.ts       # Raw persisted / lexicon document shapes
  types/views.ts         # Hydrated client-facing shapes
  api-codecs.ts          # Zod request/response validation schemas
```

App-layer changes go here; canonical protocol/lexicon/platform changes go in the
`bbthorson/antiphony` repo (see the Tech Stack note) — `apps/core-api` and
`packages/core` were both deleted in Stream 4 E2.

### apps/web → BFF Bridge (serverProxy + authenticatedApi)

- **RSC** components MUST go through `serverProxy`
  (`packages/bff-client/server-proxy.ts` → `server-proxy-http.ts`), which HTTP-calls
  the BFF's `/api/v1/*` with the session cookie forwarded as a Bearer header, and
  adapts the BFF's Antiphony-composed wire shapes to `PromptView`/`ReplyView`.
  Base is `VOXPOP_API_BASE_URL` — **required**, no fallback (E2). `getCached*`
  methods wrap calls in React `cache()` for request-scoped dedup.
- **Browser** components go through `authenticatedApi` (`packages/bff-client/client.ts`
  → base `NEXT_PUBLIC_VOXPOP_API_BASE_URL`). The browser hooks adapt the same wire
  shapes via `packages/bff-client/bff-reads.ts`.

**apps/web remaining same-origin v1 routes** (`apps/web/src/app/api/v1/`): only
`auth/session`, the `atproto/*` OAuth cluster, and `csp-report/` — everything else
is on the BFF. See `SAME_ORIGIN_PATHS` in `packages/bff-client/client.ts`.

### Data Model (Record / View / Enrichment)

- **Records** (`packages/shared/types/records.ts`): Raw persisted shapes — only user input, timestamps, and owner IDs.
- **Views** (`packages/shared/types/views.ts`): Hydrated, client-facing shapes. MUST be produced by `HydrationService.hydratePrompts()` (batched) — never hydrate in loops (N+1 reads).
- **Enrichment Records** (`*EnrichmentRecord`): Tier-2 derived state at `enrichments/<resource>/items/{id}`. Lifted into the matching View when `includePrivateData` is true (author-tier only).

```typescript
// ❌ N+1 — never do this
const views = await Promise.all(records.map(r => hydrationService.hydratePrompt(r)));

// ✅ Batched
const views = await hydrationService.hydratePrompts(records);
```

### Response Envelope

All API endpoints return one shape (enforced by `vox-pop/no-success-envelope-extras` ESLint rule):

```typescript
// Success
{ "success": true, "data": <payload> }
// Paginated: data = { items: T[], nextCursor: string | null }

// Error
{ "success": false, "error": { "message": string, "code"?: string }, "requestId": string }
```

Use `errorEnvelope(c, ...)` for every error site — never construct error shapes manually. Clients unwrap via `unwrapEnvelope()` in `packages/bff-client/envelope.ts` (apps/mobile has its own copy at `apps/mobile/src/lib/envelope.ts`).

### Auth Flow

- **Server-side (RSC):** Session cookie forwarded as `Authorization: Bearer <cookie>` in `serverProxy`. Verified by the BFF's own `sessionVerifier` (`apps/vox-pop-api/src/lib/auth/session-verifier.ts`) — **not** the Firebase Admin SDK, which is banned by ESLint and does not run on workerd.
- **Client-side:** Get `authenticatedApi` from `useAuthenticatedApi()` (AuthPort). Never construct Bearer headers manually in components — token handling belongs in the transport layer.
- **AuthPort adapters** live in `packages/web-auth/lib/auth/`: `session-token-adapter.ts` (the real one — BFF-issued session JWTs), `http-otp-adapter.ts` (responder phone-OTP, used by apps/public), `stub-adapter.ts` (unauthenticated routes). There is **no** Firebase adapter; identity phase 2 retired it.
- **AppLayout trap:** `AppLayout` renders above `AuthenticatedProviders`, so `useAuthState()` there resolves to the stub adapter (signed-out). Don't call auth hooks in the root layout.

### Rate Limiting

Shared Postgres-backed presets:
- **BFF (`apps/vox-pop-api`)**: `rateLimit(RATE_LIMITS.<preset>)` as Hono middleware per-route.
- **apps/web same-origin routes**: `rateLimit(req, RATE_LIMITS.<preset>)` wrapping the Next.js handler (delegates to the BFF's `/api/v1/system/rate-limit/check`).

Presets: `write` (10/15min), `read` (60/min), `auth` (5/min), `hourly` (20/hr), `sensitive` (5/hr), `burst` (20/min), `standard` (10/min).

---

## Core Philosophy & Agent Guidelines

*   **Vibe Limit:** Functional > Perfect. Ship it. Getting it working takes priority over complex abstractions. *Exception:* type safety and input validation are non-negotiable — the Zod/no-raw-casts rules below sit above the vibe line.
*   **Docs Rule:** Complex code requires comments.
*   **Public-First API:** Build APIs as if they are for public consumption. Ensure proper Zod validation always.
*   **Auth Hygiene:** Never manually construct Bearer headers in components. Use `authenticatedApi` (from `useAuthenticatedApi()`) for authenticated requests, `api` for public ones. Token handling is a transport concern, not a component concern. See `specs/auth-architecture.md` for details.
*   **No Server Actions:** No `use server` in RSC components. All request handlers live in `apps/web/src/app/api/*` or `apps/vox-pop-api/src/adapters/inbound/rest/*`.
*   **No Raw Casts:** Never use `as User` or `any`. Zod validates every DB read and API input/output.
*   **Regenerate What Is Generated:** Two committed files are derived from source and gated in CI, and **nothing you run locally catches either** — typecheck, lint, test and build all pass with them stale. Touch a BFF route or any schema it references → `npm run openapi -w @vox-pop/api`. Touch any `package.json` → `npm install`, because Workers Builds deploys with `npm ci`, which refuses to run when the lockfile disagrees. Commit the regenerated file alongside the change that caused it. See § Two generated files CI will fail you on.
*   **Features:** Every feature gets an entry in `docs/features.yaml` — what it is, where it lives, whether it's paid, what it ties into. Paid entries also need a doc in `docs/features/` and a member in `FeatureIdSchema`. `packages/shared/types/features.test.ts` enforces all of that against the tree, so a wrong path or an unenforced gate fails CI rather than rotting.
*   **Paid Features:** The consolidation pass **ran** (2026-08-13) — new gates now land with their feature, not in a later sweep. Follow the 6-step checklist in `docs/feature-gates.md`: enforce server-side on the route that spends, emit `TierRequiredError`, render the shared `FeatureUpsell`, and gate the spend but never the teardown. `UNGATED_PENDING_CONSOLIDATION` in `features.test.ts` is empty; adding an id back to it is an admission, not a shortcut. A tier is granted by `scripts/grant-tier.mjs` (there is no Stripe yet). **Note `tier` means three unrelated things** — user plan, call-forwarding number kind, org plan; check which one you're reading.

---

## How work lands on master

`master` is protected by a repository ruleset (not the legacy branch-protection
API — `gh api repos/:owner/:repo/rules/branches/master` is where to read it):

*   **A pull request is required.** A direct push is refused, including by the
    owner: there are no bypass actors.
*   **Force-pushes and branch deletion are refused.**
*   **Four status checks must pass**, all from ci.yml: `build`, and the three
    `Build <app> for Cloudflare (mirrors Workers Builds)` jobs. Each is pinned
    to the GitHub Actions app id, so a check with a matching name from any other
    app does not satisfy it.

Two consequences worth knowing before you touch `.github/workflows/ci.yml`:

*   **Never add `paths-ignore` to ci.yml.** A required check that does not run
    never reports, and GitHub blocks a pull request whose required check has not
    reported — so a prose-only PR would be permanently unmergeable with nothing
    red to explain why. The prose saving lives INSIDE the `build` job as a
    step-level guard that always reports a conclusion. See the header in
    ci.yml, which explains it at length.
*   **`Docs` is deliberately not a required check.** docs.yml uses a positive
    `paths:` filter, so it does not run for code-only changes — requiring it
    would reintroduce the same problem from the other direction.

Approvals are set to zero, because a solo maintainer cannot approve their own
pull request and a `1` would block every merge. The gate here is CI, not review.

---

## Agent Navigation Guide (Documentation & Specs Index)

Read these architectural and setup documents to understand different parts of the system.

### 1. Active Codebase Architecture (What is true today)
*   **System Boundaries & Topology:** Read `specs/architecture.md`
*   **Three-Tier Data Separation:** Read `specs/data-separation.md`
*   **Database Model:** Read `specs/data-model.md`
*   **Authentication & Identity**: Read `specs/auth-architecture.md`
*   **System API (internal `/api/v1/system/*` callbacks):** Read `docs/system-api.md`
*   **Audio Pipeline (record -> upload -> AI)**: Read `specs/audio-pipeline.md`
*   **React & Next.js Patterns:** Read `specs/frontend-patterns.md`
*   **Design System & Tailwind tokens:** Read `specs/design-system.md`
*   **Public Page Styling (Editorial):** Read `specs/design-system-public.md`
*   **Positioning (who the four buyers are, and the pricing ladder):** Read `specs/positioning.md` — the internal three-level model (user / space / PDS), deliberately **not** the site IA
*   **Marketing Copy Voice:** Read `docs/voice.md`
*   **Background Jobs & Triggers:** *(none — `functions/` was deleted 2026-08-15; the spec is archived at `specs/archive/cloud-functions.md`.)* Enrichment now runs pull-first inside the BFF (`apps/vox-pop-api/src/lib/reply-enrichment.ts`). The one HTTP endpoint that outlived it, `apps/audio-rendition/`, moved to Antiphony and was deleted in #914.
*   **Testing Strategy (Emulators):** Read `specs/testing-strategy.md`
*   **Monorepo Applications Catalog:** Read `apps/README.md`
*   **AT Protocol Lexicons:** Read `lexicons/README.md`

### 2. Active Work in Progress (WIP)
*   **Organizations (the access tier)**: Read `specs/organizations.md` (design — orgs are a Vox Pop access construct that aggregates relationship info; the container ships, nothing is scoped by it yet)
*   **Workspace Repository Split Plan**: Read `specs/plan-d-repo-split.md` (decoupling platform vs. connectors)
*   **Adopting `@antiphony/shared` (retiring the forked contract)**: Read `specs/antiphony-contract-adoption.md` (**executed 2026-09-05, phases 0–5**). `types/audio.ts` and `types/blob.ts` are now thin re-exports of the npm-published contract, pinned exactly at `0.5.0` on `packages/shared`. The four hand-written copies of the post view are down to one `.extend()` for OpenAPI naming. Raising that pin is a deliberate act: `types/audio.contract.test.ts` fails if a `dev.antiphony.*` shape is redefined locally or if the re-export list stops covering what upstream publishes. The one Vox Pop narrowing is `AudioEmbedView.url` → `httpsUrl()` (audit M7 — upstream's bare `.url()` accepts `javascript:`)
*   **Prompt Reach (views/listens on the performance panel)**: Read `specs/prompt-reach-analytics.md` (**phase 1 shipped 2026-09-06** — views are counted by a public client beacon (`POST /api/v1/reach`) into nullable `prompt_app_state.view_count`, composed onto `PromptView.analytics`, and rendered as a reach section with a small-n floor on the reply rate. Counted from the CLIENT deliberately: the prompt page, the OG card renderer and the oEmbed route all fetch the same prompt, so server-side counting turns one social unfurl into three views. The numbers are advisory — the beacon is public, so nothing that spends, gates, bills or ranks may read them. Listens (phase 2, client-only work), the Analytics Engine trend (phase 3) and unfurls (phase 4) are still design. `analytics.avgEngagementScore`/`.sentimentBreakdown` remain undefined on every composed read — that is the separate F4 rollup)
*   **Inbound/Outbound Channels (settings IA)**: Read `specs/channels.md` (design proposal — channels UI over the connector control-plane)
*   **Admin Dashboard (internal staff console)**: Read `specs/admin-dashboard.md` (**P0 built** — `requireAdmin()` on a DID allowlist (`ADMIN_DIDS`), the `(admin)` route group at `/admin`, and a live `GET /admin/overview`. Every other `/api/v1/admin/*` route is mounted and gated but answers 501; P1–P4 are still design. Not org-admin, which is `specs/organizations.md`)
*   **Credential Collapse (retired the opaque `vps_` browser token)**: Read `specs/auth-credential-collapse.md` (**complete** — all phases shipped 2026-08-12; `specs/auth-architecture.md` is authoritative for the resulting model. Kept for the argument, two open design questions, and why there is no `apps/auth`)

### 3. Future & Deferred Designs (Not yet fully implemented)
*   **Stripe Billing (making Creator Pro purchasable)**: Read `specs/future/billing-stripe.md`
*   **Android Call-Killer & Contacts CRM App**: Read `specs/future/mobile-app.md`
*   **Contact Creation (naming callers + manual contacts)**: Read `specs/future/contact-creation.md`
*   **Cloud Call Routing (CFU capture-all + SIP/DID identity)**: Read `specs/future/cloud-call-routing.md`
*   **Telecom Voicemail as an Identity Wedge (carrier deployment + DID attestation)**: Read `specs/future/telecom-identity.md`
*   **Scheduled Callback Escape Hatch**: Read `specs/future/callback-scheduling.md`
*   **Upload Anti-Virus Scanning (ClamAV)**: Read `specs/future/upload-scanning.md`
*   **Social Video (posting a prompt to Bluesky as an audiogram)**: Read `specs/future/social-video-revival.md` (design — the revival case for `enrichment.social-video`, deleted 2026-08-14. Prompts only, never replies. Bluesky's one-embed union means inline playback requires a real video record and rules out a link card in the same post, so the post is a two-post thread; the render is client-side WebCodecs, since the boundary call on the features row keeps video app-tier and Antiphony waveform-only. Phase 0 (a better OG card) ships alone; phase 3 needs an OAuth scope change and therefore re-consent)
*   **Firebase → Cloudflare (Neon, R2, own JWTs)**: Read `specs/future/cloudflare-migration.md` (design — the plan to retire `functions/`, move the BFF + telephony to Workers, and replace Firestore/Firebase Auth/GCS. Gated on the `apps/web` cutover's Phase 6 soak)

### 4. Setup, Operations & Health
*   **Local Dev Stack Configuration**: Read `docs/local-dev.md`
*   **Deploying the BFF / telephony by hand (when Actions is blocked)**: Read `docs/manual-bff-deploy.md` (⚠️ telephony's half is Cloud Run-shaped and retired — it deploys via `.github/workflows/deploy-telephony-worker.yml` / `wrangler deploy` now)
*   **apps/mobile off the Firebase client SDK (identity phase 4, executed)**: Read `docs/mobile-identity-cutover.md` (§ 2 was reversed by credential collapse — read the banner first)
*   **apps/web → Cloudflare Workers cutover (COMPLETE — Phase 6 decommission done 2026-08-15)**: Read `docs/apps-web-cloudflare-cutover.md`. `inbox.voxpop.audio` is served by the `vox-pop-inbox` Worker. **App Hosting is fully retired** — there is no rollback backend, so the Worker is the only thing serving the dashboard. This closes the gate on `specs/future/cloudflare-migration.md` Phases C and D.
*   **Feature Catalog (what exists, where, and what's paid)**: Read `docs/features.yaml`, and `docs/features/<id>.md` for any gated one
*   **Feature Gate Policy (what earns a gate, how to build one)**: Read `docs/feature-gates.md`
*   **Tech Debt & Drift Registry**: Read `docs/tech-debt.md`
*   **Custom ESLint rules (`eslint-rules/`)**: the repo's own enforcement — `no-success-envelope-extras`
    and `require-success-envelope` (the response envelope), `no-firebase-data-access` (keeps
    `firebase-admin` out), `prefer-https-url` (no bare `z.string().url()`), `no-hardcoded-colors` +
    `no-arbitrary-font-size` (design tokens), `use-create-app-route`. Each rule has a sibling
    `.test.mjs`; read the rule before working around it.
*   **`infra/`**: deployed infrastructure that is not an app — currently `infra/did-web/`, the
    `.well-known/did.json` document backing the app DID. See `infra/did-web/README.md`.
*   **UX/UI Audit — apps/web inbox (July 2026, open findings)**: Read `docs/ux-audit-2026-07.md`
*   **UI/UX Audit — apps/public capture surface (July 2026, open findings)**: Read `docs/ux-audit-apps-public-2026-07.md`

### 5. Historical Archives (Completed Migrations & Snapshot Audits)
*   *Cloud Functions Architecture (`functions/`, deleted 2026-08-15)*: `specs/archive/cloud-functions.md`
*   *Hono API Extraction Plan*: `specs/archive/decoupling-migration.md`
*   *Hono API Extraction Execution Log*: `docs/archive/phase-4a-execution.md`
*   *Plan A API Contract Lock*: `specs/archive/plan-a-core-api-contract.md`
*   *Plan B Connector Primitives*: `specs/archive/plan-b-connector-boundaries.md`
*   *Plan C Astro Docs Layout*: `specs/archive/plan-c-docs-diataxis.md`
*   *People CRM Enrichment Split*: `specs/archive/people-enrichment-split.md`
*   *People Lexicon Research Prior-Art*: `specs/archive/people-lexicon-prior-art.md`
*   *June 2026 Security Audit*: `docs/archive/security-audit-2026-06.md`
*   *June 2026 UX Audit*: `docs/archive/ux-audit-2026-06.md`
*   *Signed URL Migration*: `specs/archive/signed-url-migration.md`
*   *AI Enrichment Split (original)*: `specs/archive/ai-enrichment-split.md`
*   *Beta Readiness Audit (June 2026)*: `docs/archive/beta-readiness.md`
*   *Open-Source Sync Runbook (Phase 4b)*: `docs/archive/4b-carveout-runbook.md`
*   *AT Protocol Prompt Publishing Spec (Phase 4c)*: `specs/archive/4c-atproto-prompts.md`
*   *Antiphony Rebranding & Roadmap*: `specs/archive/antiphony-roadmap.md`
*   *Antiphony Rebranding Plan*: `specs/archive/antiphony.md`
*   *Apps Public Capture Split*: `specs/archive/apps-public-split.md`
*   *Dashboard List Controls (Sort/Filter)*: `specs/archive/dashboard-list-controls.md`
*   *Replies Feed Inbox Aggregation*: `specs/archive/replies-feed-inbox.md`
*   *Stream 4 core-api Decommission Execution*: `specs/archive/stream4-f7-execution.md`
*   *Stream 4 BFF Integration Forward Plan*: `specs/archive/stream4-forward-plan.md`
*   *Hono BFF Proposal*: `specs/archive/vox-pop-bff.md`
