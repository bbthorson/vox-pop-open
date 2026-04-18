# Vox Pop Project Context

## Project Overview

Vox Pop is an engagement and productivity tool for content creators and podcasters. It enables creators to capture high-quality audio responses from their audience.

**Tech Stack:**
*   **Frontend (Web):** Next.js (App Router), React, Tailwind CSS, Shadcn/UI (`apps/web`).
*   **Frontend (Mobile):** Expo React Native (`apps/mobile`).
*   **Backend:** Firebase (Authentication, Firestore, Storage, Cloud Functions).
*   **AI:** Gemini Pro 1.5 (Transcription, Summarization).
*   **Testing:** Vitest, Playwright.
*   **Operations:** Winston (Logging), Firestore-based Rate Limiting.
*   **Validation:** Zod (shared schemas across web and functions).

## Core Philosophy & Agent Guidelines
*   **Vibe Limit:** Functional > Perfect. Ship it. Getting it working takes priority over complex abstractions. *Exception:* type safety and input validation are non-negotiable — the Zod/no-raw-casts rules below sit above the vibe line.
*   **Docs Rule:** Complex code requires comments.
*   **Public-First API:** Build APIs as if they are for public consumption. Ensure proper Zod validation always.
*   **Auth Hygiene:** Never manually construct Bearer headers in components. Use `authenticatedApi` (from `useAuth()`) for authenticated requests, `api` for public ones. Token handling is a transport concern, not a component concern. See `specs/auth-architecture.md` for details.

## Agent Navigation Guide (Specs Reference)

Read these specific architectural documents when working in their domains:

*   **Architecture & REST APIs:** Read `specs/architecture.md`
*   **Database & Firestore Model:** Read `specs/data-model.md`
*   **Background Jobs & Triggers:** Read `specs/cloud-functions.md`
*   **Authentication & Identity:** Read `specs/auth-architecture.md`
*   **React & Next.js Patterns:** Read `specs/frontend-patterns.md`
*   **Design System & UI Theme (Workspace):** Read `specs/design-system.md`
*   **Editorial Register (Public Pages):** Read `specs/design-system-public.md`
*   **Audio Pipeline (record → upload → AI):** Read `specs/audio-pipeline.md`
*   **Mobile App (Expo / React Native):** Read `specs/mobile-app.md`
*   **AT Protocol Lexicon Alignment:** Read `specs/lexicons.md`
*   **Decoupling Migration (core/hosted split):** Read `specs/decoupling-migration.md`
*   **Testing Strategy (Emulators):** Read `specs/testing-strategy.md`
*   **Signed URL Migration:** Read `specs/signed-url-migration.md`
*   **Upload Scanning Plan:** Read `specs/upload-scanning.md`

---

## Quick Start
*   **Install Dependencies:** `npm install`
*   **Development Server:** `npm run dev`
*   **With Emulators:** `npx firebase emulators:start --only auth,firestore,functions,storage --project demo-vox-pop`
