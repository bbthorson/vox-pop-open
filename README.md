# Vox Pop

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

Vox Pop is an engagement and productivity tool for content creators, podcasters, and communities. It captures high-quality audio responses from an audience and gives creators a CRM-style workspace to triage, transcribe, and reply.

## Open-Core Architecture

Vox Pop follows an **open-core** model with a clean separation between open and hosted tiers:

- **Open core (MIT, public)** — Maintained in the independent repository [github.com/bbthorson/antiphony](https://github.com/bbthorson/antiphony) (deployed at `api.antiphony.dev`), which publishes the platform contract as `@antiphony/shared` on npm.
- **Hosted product (this monorepo)** — `apps/web/` (creator dashboard on Cloudflare Workers), `apps/public/` (marketing + audience capture on Cloudflare Pages/Workers), `apps/embed/` (recording widget), `apps/vox-pop-api/` (Hono BFF gateway on Cloudflare Workers with Postgres/PGlite + R2), `apps/telephony/` (Twilio SIP connector on Cloudflare Workers), and `apps/mobile/` (Expo client).

See [FEATURES.md](docs/FEATURES.md) for the per-feature openness map.

### Platform & Connectors

- **Platform (the hub)** — Consumed via the externalized Antiphony platform service (`api.antiphony.dev`). Handles canonical posts, profiles, and basic AT Protocol lexicon records.
- **BFF Gateway** — `apps/vox-pop-api/`. Composes views by fetching canonical posts from Antiphony and joining them with local app-enrichments (sentiment/energy/engagement scores, CRM notes, screening rules) stored in Postgres / Neon and Cloudflare R2. Transcripts are Antiphony's: the BFF reads them off the post (`embed.transcript`) rather than producing them.
- **Connectors / clients** — Ingress doors: `apps/telephony` (Twilio phone door), `apps/embed` (Vite widget). Egress readers: `apps/web` (dashboard), `apps/public` (audience prompt pages), `apps/mobile` (Expo).

---

## Architecture

Composed BFF topology:

```
Browser / Mobile / Embed
     │
     ▼
apps/web / apps/public / apps/embed / apps/mobile (Clients)
     │
     ▼
apps/vox-pop-api (Hono BFF Gateway) ──HTTP──► api.antiphony.dev (Antiphony Platform)
   ├─ Composes composed-views                       ├─ Canonical posts/profiles
   ├─ Accesses App-Enrichments & CRM                └─ Signed Storage CDN URLs
   ├─ Integrates apps/telephony (Twilio)
   ├─ Session JWT authority & refresh token rotation
   └─ AI reply scoring (Clef on Workers AI)
                   │
                   ▼
         Postgres (Neon / local PGlite) + Cloudflare R2
```

---

## Tech Stack

- **BFF API Gateway:** Hono + Neon Postgres / PGlite + R2 (`apps/vox-pop-api`).
- **Creator Dashboard:** Next.js (App Router) on Cloudflare Workers (`apps/web`).
- **Public & Marketing:** Astro 7 on Cloudflare Pages/Workers (`apps/public`).
- **Embed Widget:** Vite SPA on Cloudflare Pages/Workers (`apps/embed`) + React primitives (`packages/brand-ui`).
- **Telephony Connector:** Hono on Cloudflare Workers (`apps/telephony`).
- **Mobile Client:** React Native / Expo with offline op-sqlite store (`apps/mobile`).
- **AI Enrichment:** Cloudflare's Clef decision model on Workers AI via the BFF's `AI` binding (`@cf/cloudflare/clef-flash`; `CLEF_MODEL=clef` for the larger one) — sentiment, energy and engagement scores from the Antiphony transcript (`apps/vox-pop-api/src/lib/reply-scorer.ts`). Transcription itself runs on Antiphony.
- **Contracts & Validation:** Zod schemas and codecs in `@vox-pop/shared` (`packages/shared`).
- **Domain Services:** `@vox-pop/hosted` (`packages/hosted`).
- **Testing:** Vitest (unit + integration with in-memory PGlite), Playwright (E2E).

---

## Getting Started

### Prerequisites

- Node.js 22 (see `.nvmrc`)
- npm

Run `npm run doctor` anytime to check prerequisites and free ports.

### Install

```bash
git clone https://github.com/bbthorson/vox-pop.git
cd vox-pop
npm install
```

### Run the full stack (preferred for development)

One command boots the local PGlite database, runs migrations and seeds, and starts the BFF, web dashboard, and public site:

```bash
npm run dev:stack
```

| Service | URL |
|---------|-----|
| Creator Dashboard (Next.js) | http://localhost:3000 |
| Public site (capture + marketing) | http://localhost:3002 |
| Hono BFF Gateway | http://localhost:8091 |

To sign in locally during dev, visit http://localhost:3000/dev-login or run:
```bash
curl -X POST http://localhost:3000/api/auth/dev-login
```

See **[`docs/local-dev.md`](docs/local-dev.md)** for the full runbook, troubleshooting, and instructions for running individual services.

---

## Verification

```bash
# Workspace Typechecking
npm run typecheck

# Workspace Linting
npm run lint

# Documentation link validation
npm run lint:docs

# Workspace unit and integration tests
npm run test
```

---

## Documentation

### Architecture & Engineering

- **[`specs/architecture.md`](specs/architecture.md)** — Topology, request paths, and error shapes.
- **[`specs/data-model.md`](specs/data-model.md)** — Data model and schema mappings.
- **[`specs/data-separation.md`](specs/data-separation.md)** — Platform vs app data tier separation.
- **[`specs/auth-architecture.md`](specs/auth-architecture.md)** — Ed25519 session JWTs and refresh token flow.
- **[`specs/audio-pipeline.md`](specs/audio-pipeline.md)** — Record → upload → AI enrichment pipeline.

### Frontend & UI

- **[`specs/frontend-patterns.md`](specs/frontend-patterns.md)** — React + Next.js conventions.
- **[`specs/design-system.md`](specs/design-system.md)** — Workspace UI design system.
- **[`specs/design-system-public.md`](specs/design-system-public.md)** — Editorial register for public pages.
- **[`specs/future/mobile-app.md`](specs/future/mobile-app.md)** — Mobile app CRM specifications.

### Operations & Testing

- **[`specs/testing-strategy.md`](specs/testing-strategy.md)** — Testing approach across workspaces.
- **[`specs/future/upload-scanning.md`](specs/future/upload-scanning.md)** — Anti-abuse for anonymous uploads.
- **[`lexicons/README.md`](lexicons/README.md)** — AT Protocol lexicon alignment.
- **[`specs/archive/README.md`](specs/archive/README.md)** — Index of archived migration specs and runbooks.

### Project Meta

- **[`CLAUDE.md`](CLAUDE.md)** — Engineering rules + agent navigation guide.
- **[`docs/FEATURES.md`](docs/FEATURES.md)** — Per-feature openness map (open-core vs hosted).
- **[`SECURITY.md`](SECURITY.md)** — How to report a vulnerability. Architecture notes are in [`docs/SECURITY.md`](docs/SECURITY.md).
- **[`docs/roadmap.md`](docs/roadmap.md)** — Forward-looking work.

---

## License

MIT — see [LICENSE](LICENSE) at the repo root.

The embed widget (`apps/embed`, `packages/brand-ui`, `packages/design-tokens`) is
also published as a public one-way mirror,
[bbthorson/vox-pop-embed](https://github.com/bbthorson/vox-pop-embed), regenerated
from this repo by `.github/workflows/sync-embed-mirror.yml`. Edit it here, never
there.

