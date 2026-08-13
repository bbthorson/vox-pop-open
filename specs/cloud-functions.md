---
status: active
last_validated: 2026-08-11
---

# Spec: Cloud Functions Architecture

## Overview
Our Firebase Cloud Functions (`functions/src/`) handle asynchronous organization claims management and high-memory side-effects (like social video rendering).

> **Architectural Note:** AI enrichment (transcription, sentiment analysis, energy scoring, summarization) and voice isolation originally ran as Firestore triggers in `functions/src/triggers/replies.ts`. That cluster was removed and migrated to a pull-first enrichment pipeline inside the Hono BFF gateway (`apps/vox-pop-api/src/lib/reply-enrichment.ts` & `reply-scorer.ts`). `functions/` is now strictly focused on org triggers and the `generateVideo` callable.

## 1. Directory Structure

- **`/triggers`**: Event-driven functions that respond to Firestore database changes (`organizations.ts`).
- **`/callable`**: On-demand functions called directly by the client using the Firebase Client SDK (`generateVideo.ts`).
- **`/services`**: Shared business logic and third-party API drivers (e.g. video rendering).

## 2. Callable Functions (`/callable`)
Use a `callable` when the client needs to initiate an action and wait for the result.
*   **Example:** `generateVideo` — takes reply audio and metadata, renders a formatted social video snippet via FFmpeg, and returns a download URL.
*   **Authentication:** The Firebase library automatically attaches the user's `uid` to the `context`. Always verify context auth before executing logic.

## 3. Firestore Triggers (`/triggers`)
Event-driven triggers handle cross-collection synchronization and organization claims updates.

### Active Triggers (`triggers/organizations.ts`)

| Trigger | Event | Purpose |
|---------|-------|---------|
| `onOrganizationUpdated` | `onWrite` | Synchronizes custom claims and organization membership records when organization roles or memberships change. |

### Migration History: AI Enrichment Move to BFF
As recorded in [`docs/FEATURES.md`](../docs/FEATURES.md) and [`specs/audio-pipeline.md`](audio-pipeline.md):
- Delivery-based Firestore triggers for AI processing occasionally dropped work on transient failures or Firestore event drops.
- AI transcription, sentiment analysis, energy level detection, engagement scoring, key quote extraction, and tag generation were moved to the Hono BFF (`apps/vox-pop-api`).
- The BFF runs a pull-first sweep (`enrichment-sweep.ts`) using `gemini-3.1-flash-lite-preview` (configurable via `GEMINI_MODEL`).
- Enrichment gating is **built, ingest-side** (2026-08-13). `runReplyEnrichment` resolves the *prompt author* — the payer, not the replier — and skips scoring entirely when they are not `creator_pro`, so the LLM call never happens rather than happening and being hidden. Skipped replies land at `aiStatus: 'gated'`, a terminal state the sweep does not re-claim. Studio denoising (`audio.voice-isolation`) still has no implementation, and therefore no gate. See [`docs/features/enrichment-ai-metadata.md`](../docs/features/enrichment-ai-metadata.md) for why ingest-side won over read-side, and [`docs/features.yaml`](../docs/features.yaml) for status.

## 4. Shared Types & Standards
Cloud Functions share Zod schemas and record contracts from `@vox-pop/shared`.
*   Import from: `packages/shared/types/records.ts`
*   Ensures consistent validation and data contracts across clients, BFF, and background workers.

