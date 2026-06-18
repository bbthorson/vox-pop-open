# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Vox Pop is an engagement and productivity tool for content creators and podcasters. It enables creators to capture high-quality audio responses from their audience.

**Tech Stack:**
*   **Open-core API:** Hono (`apps/core-api`) + firebase-admin. Standalone deployment on Firebase App Hosting; serves `/api/v1/*` for apps/web RSC and direct embed clients (and future mobile clients). **Deploys from the public mirror** (`bbthorson/vox-pop-core`), not this repo — auto-synced via `.github/workflows/sync-public-core.yml` when commits to master touch any synced subtree: `apps/core-api/`, `apps/embed/`, `packages/core/`, `packages/shared/`, `packages/design-tokens/`, `packages/embed-ui/`, or `lexicons/`. See `docs/4b-carveout-runbook.md` § "keeping the public repo in sync".
    *   **Editing discipline:** ALWAYS commit changes to any synced subtree (`apps/core-api/`, `apps/embed/`, `packages/core/`, `packages/shared/`, `packages/design-tokens/`, `packages/embed-ui/`, `lexicons/`) on **this private repo's master**. The auto-sync mirror is one-way (private → public). Editing on the public repo creates a divergence that needs manual reconciliation. (The authoritative list is `SUBTREES` in `.github/workflows/sync-public-core.yml`.)
*   **Frontend (Web):** Next.js (App Router), React, Tailwind CSS, Shadcn/UI (`apps/web`). Pure HTTP client of `apps/core-api` via `serverProxy` + `CORE_API_BASE_URL`.
*   **Frontend (Mobile):** *None currently.* The prior Expo app (`apps/mobile`) was removed 2026-06; a rebuild around a new set of workflows is planned. See `specs/mobile-app.md` (being reworked).
*   **Backend services:** Firebase (Auth, Firestore, Storage, Cloud Functions).
*   **AI:** Gemini Pro 1.5 (Transcription, Summarization), in `functions/`.
*   **Testing:** Vitest, Playwright.
*   **Operations:** pino (`apps/core-api`); Winston (`apps/web` — migrating to pino post-Phase-4a). Firestore-backed rate limiting.
*   **Validation:** Zod — shared schemas in `packages/shared` (records, views, request codecs) consumed by core-api, web, and functions.

---

## Commands

**Install:** `npm install`

**Dev servers:**
```bash
npm run dev:stack                               # full stack: emulators + core-api + web + seed (preferred)
npm run doctor                                  # preflight: Node 22, Java on PATH, firebase CLI, free ports

# Individual pieces (see docs/local-dev.md):
npm run dev                                     # apps/web — http://localhost:3000
PORT=8090 VOXPOP_USE_EMULATOR=true npm run dev -w @vox-pop/core-api   # apps/core-api — http://localhost:8090
npx firebase emulators:start --only auth,firestore,storage --project vox-pop-simple
```
Requires Node 22 (not 25 — breaks core-api's tsx dev) and a JDK on PATH (emulators).
core-api runs on :8090 locally because the firestore emulator owns :8080. Emulator
dev config is committed at `apps/web/.env.development`.

**Tests:**
```bash
npm run test -w @vox-pop/web                    # all web tests
npm run test -w @vox-pop/core-api               # all core-api tests
npm run test -w @vox-pop/core                   # all core package tests
npm run test -w @vox-pop/web -- src/path/to/foo.test.ts   # single file
npm run test:e2e -w @vox-pop/web                # Playwright e2e
```

**Type checking & lint:**
```bash
npm run typecheck                               # all workspaces
npm run lint                                    # all workspaces
npm run lint -w @vox-pop/core-api               # single workspace
```

**Other:**
```bash
npm run seed:dev -w @vox-pop/web                # seed dev Firestore data
```

---

## Architecture

### Three-Tier Topology

| Tier | Deployable | Role |
|------|-----------|------|
| **Tier 1 — core** | `apps/core-api/` (Hono on Firebase App Hosting) | Canonical records (prompts, replies, users), public REST API. Open source. |
| **Tier 2 — hosted** | `functions/` (Cloud Functions), `apps/telephony/` | AI enrichment, channel adapters (SIP/telephony), async triggers. Permanently closed. |
| **Tier 3 — clients** | `apps/web/`, `apps/embed/` (mobile rebuild planned) | UI surfaces; pure HTTP consumers of Tier 1 + Tier 2. |

### core-api Hexagonal Structure

```
apps/core-api/src/
  adapters/
    inbound/rest/        # Hono route handlers — one file per resource group
                         #   (e.g. users-me.ts, prompts.ts, replies.ts)
    outbound/firebase/   # Firebase-wired dependency bindings
                         #   core-services-firebase.ts — CoreServices aggregate
                         #   *-dependencies.ts — one per domain (prompts, replies, users…)
  use-cases/             # Cross-resource orchestration (currently sparse)
  lib/                   # Shared utilities (auth middleware, rate-limit, error-envelope, logger)
  middleware/            # Hono middleware (auth, rate-limit, request-id)
packages/core/
  services/              # Domain services — NO Firebase imports allowed here
  ports/                 # Interfaces that outbound adapters implement (auth-port, core-services…)
packages/shared/
  types/records.ts       # Raw Firestore document shapes
  types/views.ts         # Hydrated client-facing shapes
  api-codecs.ts          # Zod request/response validation schemas
```

`packages/core/` has `firebase-admin` and `firebase/*` banned via ESLint. All Firebase-specific code lives in `apps/core-api/src/adapters/outbound/firebase/`.

### apps/web → core-api Bridge (serverProxy)

RSC components MUST NOT call `services/` directly. They go through:

```
RSC component
  → serverProxy (apps/web/src/lib/api/server-proxy.ts)
    → httpImpl (server-proxy-http.ts) — HTTP call to core-api /api/v1/*
      — session cookie forwarded as Bearer Authorization header
```

`serverProxy` methods named `getCached*` wrap calls in React `cache()` for request-scoped deduplication.

**apps/web remaining v1 routes** (in `apps/web/src/app/api/v1/`): only `auth/`, `atproto/`, and `csp-report/` remain — everything else migrated to core-api in Phase 4a.

### Data Model (Record / View / Enrichment)

- **Records** (`packages/shared/types/records.ts`): Raw Firestore shapes — only user input, timestamps, and owner IDs.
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

Use `errorEnvelope(c, ...)` for every error site — never construct error shapes manually. Clients unwrap via `unwrapEnvelope()` in `apps/web/src/lib/api/envelope.ts`.

### Auth Flow

- **Server-side (RSC):** Session cookie forwarded as `Authorization: Bearer <cookie>` in `serverProxy`. Verified by core-api via Firebase Admin SDK.
- **Client-side:** Get `authenticatedApi` from `useAuthenticatedApi()` (AuthPort). Never construct Bearer headers manually in components — token handling belongs in the transport layer.
- **AuthPort adapters** live in `apps/web/src/lib/auth/`: `firebase-adapter.ts` (real), `stub-adapter.ts` (unauthenticated routes).
- **AppLayout trap:** `AppLayout` renders above `AuthenticatedProviders`, so `useAuthState()` there resolves to the stub adapter (signed-out). Don't call auth hooks in the root layout.

### Rate Limiting

Shared Firestore-backed presets used in both tiers:
- **core-api**: `rateLimit(RATE_LIMITS.<preset>)` as Hono middleware per-route.
- **apps/web**: `rateLimit(req, RATE_LIMITS.<preset>)` wrapping the Next.js handler.

Presets: `write` (10/15min), `read` (60/min), `auth` (5/min), `hourly` (20/hr), `sensitive` (5/hr), `burst` (20/min), `standard` (10/min).

---

## Core Philosophy & Agent Guidelines

*   **Vibe Limit:** Functional > Perfect. Ship it. Getting it working takes priority over complex abstractions. *Exception:* type safety and input validation are non-negotiable — the Zod/no-raw-casts rules below sit above the vibe line.
*   **Docs Rule:** Complex code requires comments.
*   **Public-First API:** Build APIs as if they are for public consumption. Ensure proper Zod validation always.
*   **Auth Hygiene:** Never manually construct Bearer headers in components. Use `authenticatedApi` (from `useAuthenticatedApi()`) for authenticated requests, `api` for public ones. Token handling is a transport concern, not a component concern. See `specs/auth-architecture.md` for details.
*   **No Server Actions:** No `use server` in RSC components. All request handlers live in `apps/web/src/app/api/*` or `apps/core-api/src/adapters/inbound/rest/*`.
*   **No Raw Casts:** Never use `as User` or `any`. Zod validates every DB read and API input/output.
*   **Paid Features:** Record gate in `docs/feature-gates.md`, ship ungated. One consolidated pass adds all gates before beta.

---

## Agent Navigation Guide (Specs Reference)

Read these specific architectural documents when working in their domains:

*   **Architecture & REST APIs (two-backend topology):** Read `specs/architecture.md`
*   **Data Separation (three-tier doors/enrichments/clients model — what goes in core-api vs tier 2 vs apps/web):** Read `specs/data-separation.md`
*   **AI Enrichment Split (staged migration plan for moving AI fields off ReplyRecord):** Read `specs/archive/ai-enrichment-split.md`
*   **People Enrichment Split (the design behind `apps/relationships`):** Read `specs/people-enrichment-split.md`. Companion: `specs/people-lexicon-prior-art.md` (AT Proto + vCard/jCard alignment).
*   **Relationships Service (`apps/relationships/` — tier-2, closed):** per-viewer CRM notes/tags + identity-merge at `enrichments/people/items/{viewerUid}_{targetUid}`. Hono; verifies bearers locally; domain logic in `packages/hosted`. The dashboard composes the People view from core-api's canonical reads + this service's notes/merge-map (core-api stays ignorant of it). See `apps/relationships/README.md`.
*   **Decoupling Migration (apps/web ↔ apps/core-api split — Phase 4a complete):** Read `specs/decoupling-migration.md`
*   **Database & Firestore Model:** Read `specs/data-model.md`
*   **Background Jobs & Triggers:** Read `specs/cloud-functions.md`
*   **Authentication & Identity (bearer = ID token OR session cookie):** Read `specs/auth-architecture.md`
*   **React & Next.js Patterns:** Read `specs/frontend-patterns.md`
*   **Design System & UI Theme (Workspace):** Read `specs/design-system.md`
*   **Editorial Register (Public Pages):** Read `specs/design-system-public.md`
*   **Audio Pipeline (record → upload → AI):** Read `specs/audio-pipeline.md`
*   **Mobile App (NOTE: the prior `apps/mobile` Expo app was removed 2026-06 and is being rebuilt around a new set of workflows — this spec predates the rebuild and is being reworked; treat as historical/aspirational until updated):** Read `specs/mobile-app.md` — the unified mobile spec ("phone + contacts replacement", Android-first; product strategy, capture phases, hybrid local-first/backend-canonical data model, op-sqlite, contacts/CRM lifecycle + Attic, screening allowlist, contact sync + opt-in discovery directory, callback escape-hatch summary, codebase/hosting, phased build plan). `specs/consumer-call-app.md` is a redirect stub merged into it.
*   **Scheduled Callbacks (A↔B↔VoxPop bridge escape hatch — design only, Cloud Tasks + telephony; the deep design behind `mobile-app.md` § 8):** Read `specs/callback-scheduling.md`
*   **AT Protocol Lexicon Alignment:** Read `lexicons/README.md`
*   **AT Protocol Prompt Publishing (Phase 4c plan, in open-core):** Read `specs/4c-atproto-prompts.md`
*   **Local Dev Stack (one-command `npm run dev:stack` — emulators + core-api + web + seed; ports, env, dev-login, troubleshooting Node 22 / Java / port collisions):** Read `docs/local-dev.md`
*   **Testing Strategy (Emulators):** Read `specs/testing-strategy.md`
*   **Signed URL Migration:** Read `specs/archive/signed-url-migration.md`
*   **Upload Scanning Plan:** Read `specs/upload-scanning.md`
*   **Open-Source Carve-Out Runbook (Phase 4b):** Read `docs/4b-carveout-runbook.md`
*   **Feature Gates (pre-beta paid-feature registry):** Read `docs/feature-gates.md` whenever building a feature that should be paid-gated — add an entry, ship ungated, gates go in via one consolidated pass before beta.
*   **Tech Debt, Architecture Drift, and remaining work (the single "what's left" registry — AT Protocol polish, loading-paradigm candidates, deferred migrations):** Read `docs/tech-debt.md`.
