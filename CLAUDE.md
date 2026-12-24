---
status: active
last_validated: 2026-12-16
---

# CLAUDE.md

Guidance for Claude Code (claude.ai/code) working in this repository.

## Project Overview

Vox Pop is an engagement and productivity tool for content creators and
podcasters. It captures high-quality audio responses from their audience.

**Tech Stack:**

*   **App API (BFF):** Hono (`apps/vox-pop-api`, package `@vox-pop/api`) on a
    **Cloudflare Worker** (`src/worker.ts`, `apps/vox-pop-api/wrangler.jsonc`).
    Serves `/api/v1/*` for every client. It is the **app-layer composition
    service**: it owns Vox Pop app data (connectors, orgs, screening,
    notifications, per-post/per-reply enrichment) in **Neon Postgres**, and
    calls the **Antiphony platform** (`api.antiphony.dev`) over HTTP for
    canonical audio posts/replies/blobs.
*   **Frontend (Web):** Next.js App Router, React, Tailwind, Shadcn/UI
    (`apps/web`). A pure HTTP client of the BFF — `serverProxy` for RSC,
    `authenticatedApi` in the browser.
*   **BFF client (`packages/bff-client`, `@vox-pop/bff-client`):** the web
    tier's shared HTTP plumbing — `serverProxy`, the browser client, jose
    session verification, wire→view adapters, route helpers. **A library, never
    deployed.** Consumed from source by `apps/web`, `apps/public`,
    `packages/web-auth`. Not `@vox-pop/api`, which is the deployed BFF this
    package *calls*.
*   **Frontend (Mobile):** `apps/mobile` — Expo consumer call-app (async
    voicemail + self-grooming contacts CRM) on a local-first op-sqlite core.
    Sync flush and pull, all three tabs, recording, playback, push, settings,
    prompt sharing, the screening allowlist and the contacts import are wired. See `apps/mobile/README.md` § What is built vs.
    TODO for the open items.
*   **Backend services:** **Neon Postgres** (app data), **Cloudflare R2**
    (blobs), **Expo push** (mobile) and **Web Push / VAPID** (browsers) for
    notifications. No Firebase SDK anywhere — `firebase-admin` is banned by
    ESLint and does not run on workerd.
*   **AI:** Cloudflare's Clef decision model on Workers AI through the BFF's
    `AI` binding (`@cf/cloudflare/clef-flash`, `CLEF_MODEL=clef` for the larger
    one) — sentiment, energy and engagement scoring. No tags or summaries since
    2026-10-07: Clef cannot write text. **Not transcription;** see
    § What belongs to Antiphony.
*   **Logging:** pino (`apps/vox-pop-api`, `apps/telephony`,
    `packages/bff-client`).
*   **Validation:** Zod. Shared schemas in `packages/shared` (`@vox-pop/shared`)
    — records, views, request codecs. Its `types/audio.ts` and `types/blob.ts`
    re-export the upstream `@antiphony/shared` protocol contract (pinned
    **exactly**, currently `0.20.2`). The two packages are different things: one
    is this app's schemas, the other is the platform wire contract.

> **Protocol and platform work does not happen here.** The open-core
> protocol/lexicon/platform lives in the standalone
> [`bbthorson/antiphony`](https://github.com/bbthorson/antiphony) repo
> (`api.antiphony.dev`, `@antiphony/shared` on npm) — **that repo is
> authoritative** for it.

---

## Commands

**Install:** `npm install`

**Dev servers:**
```bash
npm run dev:stack                               # migrate + seed + BFF + web + public (preferred)
npm run doctor                                  # preflight: Node 26, free ports
npm run dev                                     # apps/web only — http://localhost:3000
npm run seed:dev -w @vox-pop/api                # migrate + seed the local database
```
Requires Node 26 (not 25 — breaks the tsx dev runner) and **nothing else**: no
JDK, no emulators, no cloud account. `dev:stack` points `DATABASE_URL` at an
in-process PGlite database (`apps/vox-pop-api/src/lib/pglite-driver.ts`); export
your own `DATABASE_URL` to run against a Neon branch. The BFF runs on :8091. Dev
config is committed at `apps/web/.env.development`. Details in
`docs/local-dev.md`.

**Tests / typecheck / lint:**
```bash
npm run test                                    # every workspace suite (what CI runs)
npm run test -w @vox-pop/api                    # one workspace
npm run test -w @vox-pop/web -- src/path/to/foo.test.ts
npm run test:e2e -w @vox-pop/web                # Playwright
npm run typecheck                               # all workspaces
npm run lint                                    # oxlint, then lint:docs, then ESLint in every workspace
```

### Generated files CI will fail you on

Each is a committed artifact derived from source, checked by regenerating it and
diffing. **Nothing you run locally catches a stale one** — typecheck, lint, test
and build all pass with it stale, which is exactly how it gets missed.

| Artifact | Regenerate with | Triggered by |
|---|---|---|
| `apps/vox-pop-api/openapi.json` | `npm run openapi -w @vox-pop/api` | **Any** BFF route change, or any schema a route references — including changes that look internal (a new response field, an extended shared Zod schema, a renamed `operationId`) |
| `apps/vox-pop-api/openapi.public.json` | `npm run openapi -w @vox-pop/api` (same command) | Any change to a route that accepts the `api` audience or carries `x-voxpop-public`, or to a schema one references, or adding `'api'` to a route's audiences — **a diff here is a public contract change**: bump `PUBLIC_OPENAPI_INFO.version` and add a `apps/vox-pop-api/CHANGELOG.public.md` entry, or CI fails (`docs/api-versioning.md`) |
| `package-lock.json` | `npm install` | **Any** `package.json` edit |
| `apps/mobile/src/styles/tokens.css`, `apps/mobile/src/theme.generated.ts` | `npm run theme -w @vox-pop/mobile` | Mobile design-token changes |

Commit the regenerated file in the same commit as the change that caused it.

The lockfile one bites hardest: Cloudflare Workers Builds deploys each app with
a scoped `npm ci --workspace=<app>`, and **`npm ci` fails hard when
`package.json` and `package-lock.json` disagree**. Hand-adding a dependency
without `npm install` breaks the Cloudflare build while every local check stays
green, because local runs use the already-installed `node_modules`.

`npm run build` does not cover this, and does not cover much: it builds **one**
workspace (`VOXPOP_BUILD_WORKSPACE`, default `web`). Name the app you touched —
`npm run build -w @vox-pop/embed` — or run its own `build:cf` script to
reproduce a Workers Build.

### `npm run lint` also lints the docs

`lint:docs` runs `scripts/check-markdown-links.mjs` and
`scripts/check-doc-freshness.mjs`. The latter asserts that **every backticked
repo path in `docs/`, `specs/`, `.claude/skills/`, `README.md` and this file
actually exists**, and fails a `status: active` doc whose `last_validated` is
over 60 days old (warns at 45). Renaming a file means fixing the docs that cite
it, in the same change.

It also runs **Oxlint first** (`lint:ox`, config in `.oxlintrc.json`), as a
sub-second pre-pass. ESLint stays authoritative: Oxlint carries only the
correctness rules ESLint does not already run, so nothing reports twice. Before
adding a rule to `.oxlintrc.json`, check ESLint does not own it already.

---

## Architecture

### Topology

| Tier | Deployable | Role |
|------|-----------|------|
| **Platform** | Antiphony (`api.antiphony.dev`, **separate repo**) | Canonical audio posts/replies/blobs, the atproto lexicon layer, audio processing. Called by the BFF over HTTP. Not in this repo. |
| **App API (BFF)** | `apps/vox-pop-api/` (Hono on a Cloudflare Worker) | App-layer composition; owns app data in Neon Postgres. The single API origin for every client. |
| **Hosted** | `apps/telephony/` (Worker, `telephony.voxpop.audio`) | The SIP/telephony channel adapter. The only thing Twilio reaches; there is no rollback deployable. |
| **Clients** | `apps/web/`, `apps/public/`, `apps/embed/`, `apps/mobile/` | UI surfaces; pure HTTP consumers of the BFF. |

There are no background jobs, no Firestore triggers and no transcoder in this
repo. AI enrichment runs pull-first inside the BFF
(`apps/vox-pop-api/src/lib/reply-enrichment.ts`).

### What belongs to Antiphony vs. to us

**Antiphony owns the audio: it stores the files, and it runs the services that
produce metadata about them — transcription, denoise, trim, waveform. Services
built on it own the app layer.**

It is a processing platform, not a bucket. Nothing downstream should be
transcribing — ask Antiphony and read the result.

The test: *is this a fact about the audio bytes, or a fact about how an audience
behaved toward them?*

| Antiphony — stores it, or runs the service that derives it | Vox Pop (this repo) |
|---|---|
| The blob; CID, mime type, duration | Listens, likes, plays, shares |
| **Transcription** and waveform analysis | Sentiment, energy/engagement scores, summaries, tags |
| Denoise, trim, mp3 renditions | Screening, notifications, connectors, orgs |
| Processing stage state (`embed.processing`) | Per-post / per-reply app enrichment |

A transcript is a fact about the bytes, so Antiphony's service produces it. A
sentiment score *derived from* that transcript is a product judgement, so we make
it. Hence `apps/vox-pop-api/src/lib/reply-enrichment.ts` reads `embed.transcript`
and `embed.processing.transcribe` rather than transcribing.

**Decide the side before writing a new enrichment.** The pull is always toward
wherever it is cheapest to compute. The real question: would a *different* app
built on Antiphony want the same value? If yes, it is file metadata and belongs
upstream.

### BFF Hexagonal Structure

```
apps/vox-pop-api/src/
  adapters/
    inbound/rest/        # Hono route handlers — one file per resource group
    outbound/postgres/   # Neon-wired bindings (app data, enrichment, rate limits)
    outbound/r2/         # Cloudflare R2 blob storage
    outbound/push/       # Expo push + Web Push (VAPID) senders, reply notifications
    outbound/memory/     # in-memory blob stores, used when R2 is unbound (local dev)
  lib/                   # antiphony-client, auth, idempotency, composed-reply-view,
                         #   prompt-ownership, error-envelope, openapi-route, …
  middleware/            # Hono middleware (auth, rate-limit, request-id)
packages/hosted/         # App-layer domain services (organizations, screening, …)
packages/shared/         # @vox-pop/shared
  types/records.ts       # Raw persisted / lexicon document shapes
  types/views.ts         # Hydrated client-facing shapes
  api-codecs.ts          # Zod request/response validation schemas
```

### apps/web → BFF Bridge

- **RSC** components MUST go through `serverProxy`
  (`packages/bff-client/server-proxy.ts` → `server-proxy-http.ts`), which calls
  the BFF's `/api/v1/*` with the session cookie forwarded as a Bearer header and
  adapts the Antiphony-composed wire shapes to `PromptView`/`ReplyView`. Base is
  `VOXPOP_API_BASE_URL` — **required, no fallback.** `getCached*` methods wrap
  calls in React `cache()` for request-scoped dedup.
- **Browser** components go through `authenticatedApi`
  (`packages/bff-client/client.ts`, base `NEXT_PUBLIC_VOXPOP_API_BASE_URL`).
  Browser hooks adapt the same wire shapes via
  `packages/bff-client/bff-reads.ts`.
- **Same-origin carve-out:** a short list of routes stays on apps/web rather than
  the BFF — the session and atproto OAuth endpoints. The authoritative list is
  `SAME_ORIGIN_PATHS` in `packages/bff-client/client.ts`; read it rather than
  assuming.

### Data Model (Record / View / Enrichment)

- **Records** (`packages/shared/types/records.ts`): raw persisted shapes — user
  input, timestamps, owner IDs.
- **Views** (`packages/shared/types/views.ts`): hydrated, client-facing shapes,
  composed by the BFF from the Antiphony record plus app state.
- **Enrichment records** (`*EnrichmentRecord`): tier-2 derived state in Postgres,
  lifted into the matching View for the author tier only.

**Never hydrate or compose in a loop** — batch the reads:

```typescript
// ❌ N+1
const views = await Promise.all(records.map((r) => composeOne(r)));
// ✅ one batched read, then compose
const state = await getPromptAppStates(records.map((r) => r.id));
```

### Response Envelope

Every endpoint returns one shape (enforced by the
`vox-pop/no-success-envelope-extras` and `vox-pop/require-success-envelope`
ESLint rules):

```typescript
// Success
{ "success": true, "data": <payload> }
// Paginated: data = { items: T[], nextCursor: string | null }

// Error
{ "success": false, "error": { "message": string, "code"?: string }, "requestId": string }
```

Use `errorEnvelope(c, ...)` for every error site — never hand-build an error
shape. Clients unwrap via `unwrapEnvelope()` in `packages/bff-client/envelope.ts`
(apps/mobile keeps its own copy at `apps/mobile/src/lib/envelope.ts`).

### Auth Flow

- **Server-side (RSC):** the session cookie is forwarded as
  `Authorization: Bearer <cookie>` by `serverProxy` and verified by the BFF's own
  `apps/vox-pop-api/src/lib/auth/session-verifier.ts`.
- **Client-side:** get `authenticatedApi` from `useAuthenticatedApi()` (AuthPort).
  Never construct Bearer headers in components — token handling belongs in the
  transport layer.
- **AuthPort adapters** live in `packages/web-auth/lib/auth/`:
  `session-token-adapter.ts` (the real one — BFF-issued session JWTs),
  `http-otp-adapter.ts` (responder phone-OTP, used by apps/public),
  `stub-adapter.ts` (unauthenticated routes). There is no Firebase adapter.
- **AppLayout trap:** `AppLayout` renders above `AuthenticatedProviders`, so
  `useAuthState()` there resolves to the stub adapter (signed-out). Don't call
  auth hooks in the root layout.

### Rate Limiting

Postgres-backed
(`apps/vox-pop-api/src/adapters/outbound/postgres/rate-limit-store.ts`), shared
presets: `write` (10/15min), `read` (60/min), `auth` (5/min), `hourly` (20/hr),
`sensitive` (5/hr), `burst` (20/min), `standard` (10/min), `export`
(10/min).

- **BFF:** `rateLimit(RATE_LIMITS.<preset>)` as Hono middleware per route.
- **apps/web same-origin routes:** `rateLimit(req, RATE_LIMITS.<preset>)` around
  the Next.js handler, delegating to the BFF's
  `/api/v1/system/rate-limit/check`.

---

## Core Philosophy & Agent Guidelines

*   **Vibe Limit:** Functional > Perfect. Ship it. *Exception:* type safety and
    input validation sit above the vibe line.
*   **No Raw Casts:** never `as User`, never `any`. Zod validates every DB read
    and every API input/output.
*   **Public-First API:** build every endpoint as if it were public. Zod always.
*   **Docs Rule:** complex code requires comments.
*   **Auth Hygiene:** never hand-build Bearer headers in components. See
    `specs/auth-architecture.md`.
*   **No Server Actions:** no `use server` in RSC components. Request handlers
    live in `apps/web/src/app/api/*` or
    `apps/vox-pop-api/src/adapters/inbound/rest/*`.
*   **Regenerate What Is Generated:** see § Generated files CI will fail you on.
*   **Features:** every feature gets an entry in `docs/features.yaml`. Paid
    entries also need a doc in `docs/features/` and a member of
    `FeatureIdSchema`. `packages/shared/types/features.test.ts` enforces all of
    it against the tree, so a wrong path or an unenforced gate fails CI.
*   **Paid Features:** new gates land with their feature. Follow the 6-step
    checklist in `docs/feature-gates.md`: enforce server-side on the route that
    spends, emit `TierRequiredError`, render the shared `FeatureUpsell`, gate the
    spend but never the teardown. `UNGATED_PENDING_CONSOLIDATION` in
    `features.test.ts` is empty; adding an id back to it is an admission, not a
    shortcut. Tiers are granted by `scripts/grant-tier.mjs` (no Stripe yet).
    **`tier` means three unrelated things** — user plan, call-forwarding number
    kind, org plan. Check which one you're reading.
*   **Tests:** colocated `*.test.ts`. Import `describe`/`it`/`expect`/`vi` from
    `'vitest'`, since there are no globals. Use `it`, not `test`. Never write
    mock or env cleanup: the presets in `vitest-config/` restore mocks, env
    and globals before every test. The full conventions are in
    `specs/testing-strategy.md` § Writing a test, and lint enforces them.
*   **Custom ESLint rules** in `eslint-rules/` are the repo's own enforcement:
    `require-success-envelope` + `no-success-envelope-extras` (the envelope),
    `no-firebase-data-access`, `prefer-https-url` (no bare
    `z.string().url()`), `no-hardcoded-colors` + `no-arbitrary-font-size` (design
    tokens), `use-create-app-route` (BFF routes declare middleware-derived
    responses), `prefer-vi-stub` (tests change env and globals through
    `vi.stubEnv` / `vi.stubGlobal`), `no-fetch-redirect-error` (workerd throws
    on `redirect: 'error'` while Node accepts it; use `'manual'`). Read the rule's header comment before working around it — each
    one documents the drift it was written to stop.

---

## How work lands on master

`master` is protected by a repository ruleset (not the legacy branch-protection
API — read it at `gh api repos/:owner/:repo/rules/branches/master`):

*   **A pull request is required.** Direct pushes are refused, including by the
    owner: there are no bypass actors.
*   **Force-pushes and branch deletion are refused.**
*   **Four status checks must pass**, all from ci.yml: `build`, and the three
    `Build <app> for Cloudflare (mirrors Workers Builds)` jobs (web, public,
    embed). Each is pinned to the GitHub Actions app id, so a same-named check
    from another app does not satisfy it.

Approvals are set to zero: a solo maintainer cannot approve their own PR, and a
`1` would block every merge. The gate here is CI, not review.

Before touching `.github/workflows/ci.yml`:

*   **Never add `paths-ignore` to ci.yml.** A required check that does not run
    never reports, and GitHub blocks a PR whose required check has not reported —
    so a prose-only PR would be permanently unmergeable with nothing red to
    explain why. The prose saving lives *inside* each job as a step-level guard
    that always reports a conclusion. The file's header explains this at length.
*   **`Docs` is deliberately not a required check.** docs.yml uses a positive
    `paths:` filter and does not run for code-only changes; requiring it would
    recreate the same problem from the other direction.

---

## Agent Navigation Guide

### 1. What is true today
*   **System boundaries & topology:** `specs/architecture.md`
*   **Three-tier data separation:** `specs/data-separation.md`
*   **Database model:** `specs/data-model.md`; the post/record contract is upstream in
    `bbthorson/antiphony`
*   **Authentication & identity:** `specs/auth-architecture.md`
*   **System API (internal `/api/v1/system/*` callbacks):** `docs/system-api.md`
*   **Audio pipeline (record → upload → AI):** `specs/audio-pipeline.md`
*   **Connector ingestion contract:** `specs/connector-ingestion-contract.md`
*   **React & Next.js patterns:** `specs/frontend-patterns.md`
*   **Design system & Tailwind tokens:** `specs/design-system.md`; public/editorial
    pages in `specs/design-system-public.md`
*   **Positioning (the four buyers, the pricing ladder):** `specs/positioning.md`
    — the internal three-level model, deliberately not the site IA
*   **Open core (what is open, what may be proprietary, what plans charge for):**
    `specs/open-core-placement.md`. Individual plans charge for cost only;
    org plans may charge for proprietary manager features
    (`docs/feature-gates.md` § Two tracks)
*   **Marketing copy voice:** `docs/voice.md`
*   **Testing strategy:** `specs/testing-strategy.md`
*   **Apps catalog:** `apps/README.md` · **Lexicons:** `lexicons/README.md`
*   **Antiphony contract:** `@antiphony/shared` is pinned **exactly** in
    `packages/shared/package.json`, and raising it is a deliberate act.
    `packages/shared/types/audio.contract.test.ts` fails if a `dev.antiphony.*`
    shape is redefined locally or the re-export list stops covering upstream.
    The one Vox Pop narrowing is `AudioEmbedView.url` → `httpsUrl()`. The
    adoption that set this up is archived at
    `specs/archive/antiphony-contract-adoption.md`.

### 2. Work in progress
*   **Organizations:** `specs/organizations.md` — orgs own their prompts under their
    own DID, each prompt's replies live in a reply space, and the org decides who
    hears them. Phases 1–5 ship. Phase 6 (an org's prompts and replies on its own Atmosphere
    Group host) is built, but no org can link a group until `ATPROTO_GROUP_LINKING=enabled`:
    it has never run against a real host (§ 5, "Linking is off").
    Reply spaces for personal prompts are built (`apps/vox-pop-api/src/lib/reply-space.ts`):
    reply audio uploads name their parent, and reply playback URLs are signed and expire —
    never store one. The Spaces public beta (2026-12-01) is checked in its § 5; the BFF builds
    and parses `at://` and `at:space/` URIs only in `apps/vox-pop-api/src/lib/space-uri.ts`
    (space URIs moved to `at:space/` on 2026-11-24).
*   **Admin dashboard:** `specs/admin-dashboard.md` — P0 built (`requireAdmin()`
    on an `ADMIN_DIDS` allowlist, the `(admin)` route group, a live
    `GET /admin/overview`), plus the Users, Content, Ops and Audit routes.
    The one route still mounted and gated but answering 501 is
    `POST /admin/users/:uid/reveal` (PII reveal). Not org-admin.
*   **Prompt reach:** `specs/prompt-reach-analytics.md` — the public beacon
    (`POST /api/v1/reach`) and the reach panel shipped for views; the beacon and
    counters also accept `listen`, and the client-side listen work plus the
    trend and unfurl phases are still open. Counted from the client
    deliberately: the prompt page, the OG card and the oEmbed route all fetch the
    same prompt, so server-side counting turns one unfurl into three views.
    **The numbers are advisory — the beacon is public, so nothing that spends,
    gates, bills or ranks may read them.**
*   **Settings & channels:** `specs/channels.md` — the settings sections on both
    apps, and the phone channel's model. Sign-in is AT Protocol only, so settings
    hold no email or second factor; org settings will live with the org.
*   **Repo split:** `specs/plan-d-repo-split.md`.

### 3. Design & deferred
`specs/future/` holds designs that have not shipped: Stripe billing, the mobile
call-killer app, contact creation, cloud call routing, telecom identity, callback
scheduling, upload AV scanning, social video, and the (now largely executed)
Firebase → Cloudflare migration plan. `specs/drafts/` holds earlier-stage
sketches — passkeys, mock-API dev mode, Storybook isolation, embed carve-out, the
identity roadmap. **Both directories describe things that may not exist; do not
read them as descriptions of the tree.**

### 4. Setup, operations & health
*   **Local dev:** `docs/local-dev.md` · **Telephony setup:** `docs/telephony-setup.md`
*   **Deploying by hand when Actions is blocked:** `docs/manual-bff-deploy.md`
*   **Feature catalog:** `docs/features.yaml`, plus `docs/features/<id>.md` for
    any gated one · **Gate policy:** `docs/feature-gates.md`
*   **Roadmap:** `docs/roadmap.md` · **Tech debt & drift:** `docs/tech-debt.md`
*   **Moderation (reports, takedowns, who handles them):** `docs/moderation.md`
*   **Security:** `docs/SECURITY.md`, `docs/security-log.md` (the live record; the
    August dependency audit is archived at `docs/archive/security-audit-2026-08.md`)
*   **UX audits:** `docs/ux-audit-2026-12.md` (both apps, closed out),
    `docs/ux-audit-apps-public-2026-07.md` (capture surface),
    `docs/ux-audit-2026-07.md` (apps/web inbox, complete; code comments cite its
    finding ids)
*   **Decisions:** `docs/decisions/` · **Test accounts:** `docs/testing/`
*   **`infra/`:** deployed infrastructure that is not an app — currently
    `infra/did-web/`, the `.well-known/did.json` document backing the app DID,
    and `infra/r2-avatars-cors/`, the avatar bucket's CORS policy (applied by
    hand).

### 5. History
Completed migrations, execution logs and snapshot audits live in
`specs/archive/` (indexed by `specs/archive/README.md`) and `docs/archive/`.
Read them for the *argument* behind a decision; never as a description of the
current tree.
