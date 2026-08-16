# Vox Pop

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

Vox Pop is an engagement and productivity tool for content creators, podcasters, and communities. It captures high-quality audio responses from an audience and gives creators a CRM-style workspace to triage, transcribe, and reply.

## Open-Core Architecture

Vox Pop follows an **open-core** model with a clean code-level split between the open and hosted tiers:

- **Open core (MIT, public)** — Stored in the independent repository [github.com/bbthorson/antiphony](https://github.com/bbthorson/antiphony) (deployed at `api.antiphony.dev`), which publishes the platform contract as `@antiphony/shared` on npm. This repository's own contract package is the workspace-local `@vox-pop/shared` (`packages/shared`), which carries the app-layer schemas on top; adopting the published platform package for the protocol half is tracked separately.
- **Hosted only (closed, this monorepo)** — `apps/web/` (dashboard), `apps/public/` (capture), `apps/embed/` (widget), `apps/vox-pop-api/` (Hono BFF), `functions/` (AI triggers), and `apps/telephony/` (Twilio phone door).

The open-core split is complete. Pointers to legacy sync workflows are retired, and all active client/server code in this repository interacts with Antiphony over HTTP.

See [FEATURES.md](docs/FEATURES.md) for the per-feature openness map.

### Platform & connectors

- **Platform (the hub)** — Consumed via the externalized Antiphony platform service (`api.antiphony.dev`). Handles canonical posts, profiles, and basic AT Protocol lexicon records.
- **BFF Gateway** — `apps/vox-pop-api/`. Composes views by fetching canonical posts from Antiphony and joining them with local app-enrichments (transcripts, sentiment, CRM notes).
- **Connectors / clients** — Ingress doors: `apps/telephony` (Twilio phone door), `apps/embed` (Vite widget). Egress readers: `apps/web` (dashboard), `apps/public` (audience prompt pages).

A connector's per-owner settings live in the platform behind the uniform **connector-config control plane** (`/api/v1/connectors/{connectorType}/config` — Plan B); the web settings page is the control-plane UI. See [`specs/archive/plan-b-connector-boundaries.md`](specs/archive/plan-b-connector-boundaries.md).

## Architecture

Composed BFF topology:

```
Browser / Mobile / Embed
     │
     ▼
apps/web / apps/public / apps/embed (Clients)
     │
     ▼
apps/vox-pop-api (Hono BFF Gateway) ──HTTP──► api.antiphony.dev (Antiphony Platform)
   ├─ Composes composed-views                       ├─ Canonical posts/profiles
   ├─ Accesses App-Enrichments & CRM                └─ Signed Storage CDN URLs
   ├─ Integrates apps/telephony (Twilio)
   └─ Auth-session cookie verification
                   │
                   ▼
       Firebase (Auth + Firestore + Storage)
                   │
                   ▼
         functions/ (AI Enrichment)
         transcribe, score, voice-isolate
```

`apps/vox-pop-api` is the Hono BFF composition gateway serving `/api/v1/*` for the Next.js web applications, embed widget, and telephony ingress. It delegates canonical data writes and reads to `api.antiphony.dev` over HTTP.

## Tech Stack

- **BFF API Gateway:** Hono + firebase-admin (`apps/vox-pop-api`).
- **Web UI:** Next.js (App Router), React, Tailwind, Shadcn/UI (`apps/web` / `apps/public`).
- **Embed Widget:** Vite SPA (`apps/embed`) + React component primitives (`packages/embed-ui`).
- **Backend services:** Firebase (Auth, Firestore, Storage, Cloud Functions).
- **AI Enrichment:** Google Gemini 3.1 Flash (`gemini-3.1-flash-lite-preview` in `apps/vox-pop-api`).
- **Logging:** pino (`apps/vox-pop-api`), Winston (`apps/web`).
- **Validation:** Zod schemas and request/response codecs defined in `packages/shared` (`@vox-pop/shared`).
- **Testing:** Vitest (unit + integration), Playwright (E2E).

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
| public app (audience capture) | http://localhost:3002 |
| Hono BFF Gateway | http://localhost:8091 |
| Emulator UI | http://localhost:4000 |

Emulator-only dev config is committed at `apps/web/.env.development` (no real secrets), so this works from a clean checkout. To sign in locally without SMS, `POST http://localhost:8091/api/auth/dev-login` (creates a session for the seeded `devtester` user).

See **[`docs/local-dev.md`](docs/local-dev.md)** for the full runbook, troubleshooting (Node 22, Java on PATH, port collisions), and how to run pieces individually.

### Environment (real backend)

To point the web app at a real Firebase project instead of the emulators, copy
the example env and fill in your values (this overrides `.env.development`):

```bash
cp apps/web/.env.example apps/web/.env.local
```

See `apps/web/.env.example` and `functions/.env.example` for all variables.

## Verification

```bash
# Workspace Typechecking
npm run typecheck

# Workspace Linting
npm run lint

# Run specific workspace tests
npm run test -w @vox-pop/web -- --run
npm run test -w @vox-pop/api -- --run
```

## Documentation

### Architecture & engineering

- **[`specs/architecture.md`](specs/architecture.md)** — Two-backend topology, request paths, error shapes.
- **[`specs/archive/decoupling-migration.md`](specs/archive/decoupling-migration.md)** — Phase-by-phase migration plan that landed the apps/web ↔ core-api split.
- **[`specs/data-model.md`](specs/data-model.md)** — Firestore collections, schemas, index requirements.
- **[`specs/auth-architecture.md`](specs/auth-architecture.md)** — Bearer-token + session-cookie flow, dual verification.
- **[`specs/archive/cloud-functions.md`](specs/archive/cloud-functions.md)** — Background jobs and triggers, as they were. `functions/` was deleted 2026-08-15; enrichment now runs inside the BFF.
- **[`specs/audio-pipeline.md`](specs/audio-pipeline.md)** — Record → upload → AI enrichment.

### Frontend & UI

- **[`specs/frontend-patterns.md`](specs/frontend-patterns.md)** — React + Next.js conventions.
- **[`specs/design-system.md`](specs/design-system.md)** — Workspace UI design system.
- **[`specs/design-system-public.md`](specs/design-system-public.md)** — Editorial register for public pages.
- **[`specs/future/mobile-app.md`](specs/future/mobile-app.md)** — Mobile app CRM specifications.

### Operations

- **[`specs/testing-strategy.md`](specs/testing-strategy.md)** — Emulator-first testing approach.
- **[`specs/archive/signed-url-migration.md`](specs/archive/signed-url-migration.md)** — Audio object access strategy.
- **[`specs/future/upload-scanning.md`](specs/future/upload-scanning.md)** — Anti-abuse for anonymous uploads.
- **[`lexicons/README.md`](lexicons/README.md)** — AT Protocol lexicon alignment (canonical JSON + record-shape mapping).
- **[`docs/archive/4b-carveout-runbook.md`](docs/archive/4b-carveout-runbook.md)** — Step-by-step open-source carve-out (Phase 4b).

### Project meta

- **[`CLAUDE.md`](CLAUDE.md)** — Engineering rules + agent navigation guide.
- **[`docs/FEATURES.md`](docs/FEATURES.md)** — Per-feature openness map (open-core vs hosted).
- **[`docs/SECURITY.md`](docs/SECURITY.md)** — Security disclosure process.
- **[`docs/roadmap.md`](docs/roadmap.md)** — Forward-looking work.

## License

MIT — see [LICENSE](LICENSE) at the repo root.

The open core completed its carve-out: it is no longer a directory in this repo but a standalone project at [bbthorson/antiphony](https://github.com/bbthorson/antiphony), deployed at `api.antiphony.dev`. (`apps/core-api/` and `packages/core/` were deleted in Stream 4 E2; the [Phase 4b runbook](docs/archive/4b-carveout-runbook.md) is history, not a plan.)

What remains here of the open tier is `lexicons/`, which carries its own MIT `LICENSE` so the license travels with the directory, and `packages/shared` (`@vox-pop/shared`), the contracts package that mirrors the platform's shapes alongside the app-layer ones.

Everything else — the BFF, hosted services, clients — is governed by the root MIT license today. Per [FEATURES.md](docs/FEATURES.md) those tiers are commercial *in intent* and may receive their own restrictive licenses in a follow-up, but that has not happened yet.
