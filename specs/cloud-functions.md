---
status: active
last_validated: 2026-07-16
---

# Spec: Cloud Functions Architecture

## Overview
Our Firebase Cloud Functions (`functions/src/`) handle background processing, AI enrichment, complex side-effects (like video rendering), and cross-collection data normalization.

## 1. Directory Structure

- **`/triggers`**: Event-driven functions that respond to Firestore database changes.
- **`/callable`**: On-demand functions called directly by the client using the Firebase Client SDK (`httpsCallable`).
- **`/services`**: Shared business logic, third-party API clients, and complex orchestrations used by triggers/callables.

## 2. Callable Functions (`/callable`)
Use a `callable` when the client needs to initiate an action and wait for the result.
*   **Example:** `generateVideo` — takes an audio file, triggers FFmpeg, and returns a URL.
*   **Authentication:** The Firebase library automatically attaches the user's `uid` to the `context`. Always verify context auth before executing logic.

## 3. Firestore Triggers (`/triggers`)
Use triggers for background tasks that should run automatically after data is modified, ensuring the client doesn't wait on slow tasks.

### Types of Triggers:
1. **AI Processing:** When a new `reply` is created, a trigger uses Gemini to transcribe the audio and update the `reply` document (`replies.ts`).
2. **Denormalization / Fan-out:** If a user updates their profile, a trigger might fan out that updated name back to their authored Prompts. Or updating org membership claims when `organizations` change (`organizations.ts`).

### Reply Triggers (`replies.ts`)

The `replies/{replyId}` collection has four triggers that fire on document events:

| Trigger | Event | Purpose |
|---------|-------|---------|
| `onReplyCreated` | `onCreate` | Push notification to prompt author, increment unread count, clean stale FCM tokens |
| `trackNewReplier` | `onCreate` | Track unique repliers per prompt author (first-time replier detection) |
| `transcribeAndScore` | `onCreate` | Voice isolation → AI enrichment → waveform generation (see below) |
| `markRepliesAsRead` | `onUpdate` | Decrement unread count when `readBy` array grows |

### `transcribeAndScore` — The AI Enrichment Pipeline

This is the most complex trigger. It runs on reply creation with elevated resources (`memory: "1GiB"`, `timeoutSeconds: 300`) and requires two secrets (`GEMINI_API_KEY`, `ELEVENLABS_API_KEY`).

**Steps:**
1. Validate reply data against `ReplyRecordSchema`
2. Check idempotency: skip if `aiStatus` is already `complete` or `pending`
3. Set `aiStatus: "pending"`
4. **Tier check:** Look up prompt author's tier (`reply.promptId` → `prompts/{id}.authorId` → `users/{id}.tier`)
5. **Voice isolation (paid tiers only):** If tier is in `VOICE_ISOLATION_TIERS` and `ELEVENLABS_API_KEY` is set, run ElevenLabs voice isolation. Store enhanced audio URL/path. Failure is non-fatal.
6. **Parallel execution:** Run AI enrichment (Gemini) and waveform computation (ffmpeg) concurrently via `Promise.allSettled`
7. Write all results in a single Firestore update

See `specs/audio-pipeline.md` for full pipeline documentation.

### Tier Gating Pattern

Features with external API costs (ElevenLabs voice isolation, etc.) are gated behind paid tiers to prevent uncontrolled spending. The pattern:

```typescript
const FEATURE_TIERS = new Set(["creator_pro"]);

async function getPromptAuthorTier(promptId: string): Promise<string> {
    // reply.promptId → prompt.authorId → user.tier
    // Returns "free" on any failure (safe default)
}

// In trigger:
const tier = await getPromptAuthorTier(replyData.promptId);
if (FEATURE_TIERS.has(tier) && process.env.API_KEY) {
    // Run paid feature
}
```

Key principles:
- **Safe default:** If tier lookup fails, default to `"free"` (never accidentally incur costs)
- **Non-fatal:** Paid feature failure doesn't block the core pipeline
- **Secret-gated:** Also checks that the API key secret is configured
- **Prompt author pays:** The tier of the *prompt author* determines features, not the replier

### Strict Rules for Triggers:
*   **Idempotency:** Triggers must be idempotent. They can run more than once for the same event in rare Firebase edge cases. Always check if a task has already been done (e.g., check if `reply.aiStatus` is already `complete` or `pending` before processing).
*   **Infinite Loop Prevention:** If a trigger updates the *same* document that it listens to, you **MUST** ensure the trigger payload checks what changed, or you will cause an infinite loop. Example: `if (change.after.data().transcribed === true) return;`.
*   **Domain Grouping:** Triggers are grouped by the collection they listen to (`users.ts`, `replies.ts`, etc.). 

## 4. Services (`/services`)

Shared business logic and third-party API integrations used by triggers and callables.

| Service | File | External API | Purpose |
|---------|------|-------------|---------|
| `aiService` | `aiService.ts` | Gemini 2.5 Flash | Audio transcription, sentiment analysis, engagement scoring, tagging, summarization |
| `voiceIsolationService` | `voiceIsolationService.ts` | ElevenLabs Audio Isolation | Background noise removal from audio recordings |
| `waveformService` | `waveformService.ts` | None (ffmpeg) | Compute waveform peak amplitudes for visualization |

### Secrets

| Secret | Service | Notes |
|--------|---------|-------|
| `GEMINI_API_KEY` | aiService | Required for all AI enrichment |
| `ELEVENLABS_API_KEY` | voiceIsolationService | Required only for paid-tier voice isolation |

Secrets are declared on trigger definitions via the `secrets` field and accessed via `process.env`.

## 5. Shared Types
Both the Web App and Cloud Functions share the exact same Zod schemas for database structures.
*   Import from: `packages/shared/types/records.ts`
*   **Why:** Ensures that if the web app writes a new field validated by Zod, the background workers know exactly what type to expect.
