# Vox Pop Project Context

## Project Overview

Vox Pop is an engagement and productivity tool for content creators and podcasters. It enables creators to capture high-quality audio responses from their audience.

**Tech Stack:**
*   **Open-core API:** Hono (`apps/core-api`) + firebase-admin. Standalone deployment on Firebase App Hosting; serves `/api/v1/*` for both apps/web RSC and direct mobile/embed clients. **Deploys from the public mirror** (`bbthorson/vox-pop-core`), not this repo — auto-synced via `.github/workflows/sync-public-core.yml` when commits to master touch `apps/core-api/`, `packages/core/`, or `packages/shared/`. See `docs/4b-carveout-runbook.md` § "keeping the public repo in sync".
    *   **Editing discipline:** ALWAYS commit changes to `apps/core-api/`, `packages/core/`, or `packages/shared/` on **this private repo's master**. The auto-sync mirror is one-way (private → public). Editing on the public repo creates a divergence that needs manual reconciliation. (Lesson learned 2026-04-26 when Phase 4c was authored on public; reconciling required a manual back-pull. See `feedback_edit_on_private_only.md` memory.)
*   **Frontend (Web):** Next.js (App Router), React, Tailwind CSS, Shadcn/UI (`apps/web`). Pure HTTP client of `apps/core-api` post-flip via `serverProxy` + `CORE_API_BASE_URL`.
*   **Frontend (Mobile):** Expo React Native (`apps/mobile`).
*   **Backend services:** Firebase (Auth, Firestore, Storage, Cloud Functions).
*   **AI:** Gemini Pro 1.5 (Transcription, Summarization), in `functions/`.
*   **Testing:** Vitest, Playwright.
*   **Operations:** pino (`apps/core-api`); Winston (`apps/web` — migrating to pino post-Phase-4a). Firestore-backed rate limiting.
*   **Validation:** Zod — shared schemas in `packages/shared` (records, views, request codecs) consumed by core-api, web, mobile, and functions.

## Core Philosophy & Agent Guidelines
*   **Vibe Limit:** Functional > Perfect. Ship it. Getting it working takes priority over complex abstractions. *Exception:* type safety and input validation are non-negotiable — the Zod/no-raw-casts rules below sit above the vibe line.
*   **Docs Rule:** Complex code requires comments.
*   **Public-First API:** Build APIs as if they are for public consumption. Ensure proper Zod validation always.
*   **Auth Hygiene:** Never manually construct Bearer headers in components. Use `authenticatedApi` (from `useAuth()`) for authenticated requests, `api` for public ones. Token handling is a transport concern, not a component concern. See `specs/auth-architecture.md` for details.

## Agent Navigation Guide (Specs Reference)

Read these specific architectural documents when working in their domains:

*   **Architecture & REST APIs (two-backend topology):** Read `specs/architecture.md`
*   **Data Separation (three-tier doors/enrichments/clients model — what goes in core-api vs tier 2 vs apps/web):** Read `specs/data-separation.md`
*   **AI Enrichment Split (staged migration plan for moving AI fields off ReplyRecord):** Read `specs/ai-enrichment-split.md`
*   **People Enrichment Split (design draft — deferred until apps/identity/):** Read `specs/people-enrichment-split.md`
*   **Decoupling Migration (apps/web ↔ apps/core-api split — Phase 4a complete):** Read `specs/decoupling-migration.md`
*   **Database & Firestore Model:** Read `specs/data-model.md`
*   **Background Jobs & Triggers:** Read `specs/cloud-functions.md`
*   **Authentication & Identity (bearer = ID token OR session cookie):** Read `specs/auth-architecture.md`
*   **React & Next.js Patterns:** Read `specs/frontend-patterns.md`
*   **Design System & UI Theme (Workspace):** Read `specs/design-system.md`
*   **Editorial Register (Public Pages):** Read `specs/design-system-public.md`
*   **Audio Pipeline (record → upload → AI):** Read `specs/audio-pipeline.md`
*   **Mobile App (Expo / React Native):** Read `specs/mobile-app.md`
*   **AT Protocol Lexicon Alignment:** Read `lexicons/README.md`
*   **AT Protocol Prompt Publishing (Phase 4c plan, in open-core):** Read `specs/4c-atproto-prompts.md`
*   **Testing Strategy (Emulators):** Read `specs/testing-strategy.md`
*   **Signed URL Migration:** Read `specs/signed-url-migration.md`
*   **Upload Scanning Plan:** Read `specs/upload-scanning.md`
*   **Open-Source Carve-Out Runbook (Phase 4b):** Read `docs/4b-carveout-runbook.md`
*   **Feature Gates (pre-beta paid-feature registry):** Read `docs/feature-gates.md` whenever building a feature that should be paid-gated — add an entry, ship ungated, gates go in via one consolidated pass before beta.

---

## Quick Start
*   **Install Dependencies:** `npm install`
*   **Web app (Next.js dashboard):** `npm run dev` — http://localhost:9002
*   **Core API (Hono):** `npm run dev -w @vox-pop/core-api` — http://localhost:8080
*   **With Emulators:** `npx firebase emulators:start --only auth,firestore,functions,storage --project demo-vox-pop`
    *   Add `VOXPOP_USE_EMULATOR=true` when starting `apps/core-api` for emulator-aware token verification.
