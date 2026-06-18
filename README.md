# Vox Pop

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

Vox Pop is an engagement and productivity tool for content creators, podcasters, and communities. It captures high-quality audio responses from an audience and gives creators a CRM-style workspace to triage, transcribe, and reply.

## Open-Core Architecture

Vox Pop follows an **open-core** model with a clean code-level split between the open and hosted tiers:

- **Open core (MIT, public)** — `apps/core-api/` + `packages/core/` + `packages/shared/`. The HTTP API surface, business logic, and data shapes. Self-hostable on any Firebase-compatible stack.
- **Hosted only (closed, this monorepo)** — `apps/web/`, `apps/mobile/`, `functions/`. Dashboard UI, mobile client, AI enrichment (transcription, voice isolation, scoring), IVR / call-forwarding, and the embed widget for third-party sites.

**Phase 4a is complete** (April 2026) — every open-core endpoint serves out of `apps/core-api`, with apps/web routing through it via `serverProxy` + `CORE_API_BASE_URL`. **Phase 4b is in progress** — the MIT license + carve-out runbook are in-tree; the actual `git subtree split` into [github.com/bbthorson/vox-pop-core](https://github.com/bbthorson/vox-pop-core) is the remaining manual step. Once 4b runs, this monorepo continues to host the closed tiers and consumes the open-core packages via workspace reference. See [`docs/4b-carveout-runbook.md`](docs/4b-carveout-runbook.md) for the carve-out procedure and [`specs/decoupling-migration.md`](specs/decoupling-migration.md) § Phase 4b for the strategic context.

See [FEATURES.md](docs/FEATURES.md) for the per-feature openness map.

### Platform & connectors

Orthogonal to the open/closed split is a **platform vs. connector** layering
(Plan B):

- **Platform (the hub)** — `packages/core`, `packages/shared`, `lexicons`,
  `apps/core-api`. The canonical data model, business logic, and the `/api/v1/*`
  contract. Everything else depends inward on this; nothing here depends on an
  app. (Enforced by the dependency-direction lint — Plan A, A6.)
- **Connectors / consumers** — every `apps/*`. Directional bridges to a surface
  or modality: `apps/web` (dashboard/BFF), `apps/mobile`, `apps/embed` (egress
  widget), `apps/telephony` (Twilio/SIP ingress), `apps/relationships`. Connectors own
  their modality and persist canonical state by calling the platform's HTTP API.

A connector's per-owner settings live in the platform behind the uniform
**connector-config control plane** (`/api/v1/connectors/{connectorType}/config` —
Plan B); the web settings page is the control-plane UI. See
[`specs/plan-b-connector-boundaries.md`](specs/plan-b-connector-boundaries.md).

## Architecture

Two backends, one shared Firestore data plane:

```
Browser / Mobile / Embed
     │
     ▼
apps/web (Next.js)              apps/core-api (Hono)
  ├─ App Router pages              ├─ /api/v1/* — JSON API
  ├─ RSC / serverProxy ────────────┤  (auth-gated read+write)
  ├─ Auth-session cookies          └─ Firebase-wired bindings
  ├─ IVR / Twilio (closed tier)
  ├─ atproto OAuth callbacks
  └─ Embed widget assets

                   ▲                            ▲
                   └─── shared session store ───┘
                              │
                              ▼
                  Firebase (Auth + Firestore + Storage)
                              │
                              ▼
                    functions/ (closed tier)
                    AI enrichment: transcribe,
                    score, voice-isolate
```

`apps/core-api` is a standalone [Hono](https://hono.dev) service — no Next.js, no React, no framework runtime overhead. Self-hosters can deploy it to Cloud Run, Docker, Cloudflare Workers, or any Node-compatible target.

`apps/web` is a pure HTTP client of `apps/core-api` for the API surface (post Phase 4a transport flip), plus the closed-tier surfaces (dashboard, IVR, OAuth callbacks, embed assets) that stay first-party.

## Tech Stack

- **Open-core API:** Hono + firebase-admin (`apps/core-api`).
- **Web UI:** Next.js (App Router), React, Tailwind, Shadcn/UI (`apps/web`).
- **Mobile:** Expo (React Native), TypeScript (`apps/mobile`).
- **Backend services:** Firebase (Auth, Firestore, Storage, Cloud Functions).
- **AI (closed tier):** Google Gemini 1.5 Flash (transcription, summarization).
- **Logging:** pino (`core-api`), Winston (`apps/web` — migrating to pino post-4a).
- **Validation:** Zod across packages — `Records`, `Views`, request/response codecs all defined once in `packages/shared`.
- **Testing:** Vitest (unit + component), Playwright (E2E).

## Getting Started

### Prerequisites

- Node.js 22 (see `.nvmrc`) — newer majors are not supported (Node 25 breaks core-api's dev server)
- npm
- A JDK (17+) on your `PATH` — the Firebase emulators run on the JVM
- A Firebase project (only for deploying against real infra — local dev uses the emulators)

Run `npm run doctor` anytime to check these prerequisites (Node version, Java, Firebase CLI, free ports).

### Install

```bash
git clone https://github.com/bbthorson/vox-pop-simple.git
cd vox-pop-simple
npm install
```

### Run the full stack (preferred for development)

One command boots the Firebase emulators, core-api, the web app, and seeds dev
data — all wired together:

```bash
npm run dev:stack
```

| Service | URL |
|---------|-----|
| Web app (Next.js dashboard) | http://localhost:3000 |
| Core API (Hono) | http://localhost:8090 |
| Emulator UI | http://localhost:4000 |

Emulator-only dev config is committed at `apps/web/.env.development` (no real
secrets), so this works from a clean checkout. To sign in locally without SMS,
`POST /api/auth/dev-login` (creates a session for the seeded `devtester` user).

See **[`docs/local-dev.md`](docs/local-dev.md)** for the full runbook,
troubleshooting (Node 22, Java on PATH, port collisions), and how to run pieces
individually.

### Environment (real backend)

To point the web app at a real Firebase project instead of the emulators, copy
the example env and fill in your values (this overrides `.env.development`):

```bash
cp apps/web/.env.example apps/web/.env.local
```

See `apps/web/.env.example` and `functions/.env.example` for all variables.

## Verification

```bash
# core-api
npm run typecheck -w @vox-pop/core-api
npm run lint -w @vox-pop/core-api
npm run test -w @vox-pop/core-api -- --run
npm run build -w @vox-pop/core-api      # esbuild; bundle stays < 500kb

# apps/web
npm run lint -w @vox-pop/web
npm run test -w @vox-pop/web -- --run
npm run build -w @vox-pop/web
```

## Documentation

### Architecture & engineering

- **[`specs/architecture.md`](specs/architecture.md)** — Two-backend topology, request paths, error shapes.
- **[`specs/decoupling-migration.md`](specs/decoupling-migration.md)** — Phase-by-phase migration plan that landed the apps/web ↔ core-api split.
- **[`specs/data-model.md`](specs/data-model.md)** — Firestore collections, schemas, index requirements.
- **[`specs/auth-architecture.md`](specs/auth-architecture.md)** — Bearer-token + session-cookie flow, dual verification.
- **[`specs/cloud-functions.md`](specs/cloud-functions.md)** — Background jobs and triggers.
- **[`specs/audio-pipeline.md`](specs/audio-pipeline.md)** — Record → upload → AI enrichment.

### Frontend & UI

- **[`specs/frontend-patterns.md`](specs/frontend-patterns.md)** — React + Next.js conventions.
- **[`specs/design-system.md`](specs/design-system.md)** — Workspace UI design system.
- **[`specs/design-system-public.md`](specs/design-system-public.md)** — Editorial register for public pages.
- **[`specs/mobile-app.md`](specs/mobile-app.md)** — Expo / React Native patterns.

### Operations

- **[`specs/testing-strategy.md`](specs/testing-strategy.md)** — Emulator-first testing approach.
- **[`specs/archive/signed-url-migration.md`](specs/archive/signed-url-migration.md)** — Audio object access strategy.
- **[`specs/upload-scanning.md`](specs/upload-scanning.md)** — Anti-abuse for anonymous uploads.
- **[`lexicons/README.md`](lexicons/README.md)** — AT Protocol lexicon alignment (canonical JSON + record-shape mapping).
- **[`docs/4b-carveout-runbook.md`](docs/4b-carveout-runbook.md)** — Step-by-step open-source carve-out (Phase 4b).
- **[`docs/openapi.yaml`](docs/openapi.yaml)** — OpenAPI 3.0 spec for `/api/v1/*`.

### Project meta

- **[`CLAUDE.md`](CLAUDE.md)** — Engineering rules + agent navigation guide.
- **[`docs/FEATURES.md`](docs/FEATURES.md)** — Per-feature openness map (open-core vs hosted).
- **[`docs/CONTRIBUTING.md`](docs/CONTRIBUTING.md)** — Contribution workflow.
- **[`docs/SECURITY.md`](docs/SECURITY.md)** — Security disclosure process.
- **[`docs/roadmap.md`](docs/roadmap.md)** — Forward-looking work.

## License

MIT — see [LICENSE](LICENSE) at the repo root.

The open-core directories (`apps/core-api/`, `packages/core/`, `packages/shared/`) carry their own MIT `LICENSE` files so the license travels cleanly with the [Phase 4b subtree split](docs/4b-carveout-runbook.md) into the public [vox-pop-core](https://github.com/bbthorson/vox-pop-core) repo. The closed-tier directories (`apps/web/`, `apps/mobile/`, `functions/`) are governed by the root MIT license today; per [FEATURES.md](docs/FEATURES.md), they're "Tier 2: Proprietary (Hosted App)" in intent and may receive their own restrictive licenses in a follow-up.
