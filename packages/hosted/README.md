# @vox-pop/hosted

**Status:** scaffolded, empty. Phase 2 structural landing only; the AI pipeline physically lives in [`functions/`](../../functions/) today.

The closed-source enrichment tier of Vox Pop. Per [`specs/decoupling-migration.md`](../../specs/decoupling-migration.md), this package is intended to hold:

- Transcription (Gemini)
- Voice isolation (ElevenLabs)
- Scoring / sentiment / AI labels
- Social video generation
- SIP call ingestion
- Any future consumer-product code that's not open-source

And is free to use:

- Firebase SDK imports (both `firebase` and `firebase-admin`) — hosted is provider-specific by design, unlike core
- External enrichment SDKs (Gemini, ElevenLabs, etc.)

## Current state

`functions/` already carries zero imports from `apps/web/` — it's isolated from the web tier and consumes Firestore triggers as its event source. That makes it architecturally the hosted tier already; only the directory location is wrong for the workspace boundary.

Moving the code here is a separate task because Firebase Functions deployment is sensitive to directory layout (see the `bundled-shared` indirection in `functions/package.json`). The relocation will happen when either:

1. Hosted needs to run outside Cloud Functions (e.g., Cloud Run), or
2. Phase 4 (core extraction) begins in earnest.

## Rules when code starts migrating

1. **No `apps/web/` or `apps/mobile/` imports.** The dependency arrow points client → core ← hosted, never the other way. ESLint enforces this.

2. **Consume events via `EventPublisher`.** The contract is defined in [`packages/core/events/event-publisher.ts`](../core/events/event-publisher.ts). Today the Firestore-trigger implementation is implicit (the write is the event); post-abstraction, core calls `eventPublisher.publish(...)` and the binding decides the transport.

3. **Write enrichment results back via core's REST API** (`POST /api/internal/enrichments/:replyId`), not via direct Firestore writes. This preserves the network-shaped interface even while everything runs in-process.

4. **Shared types** stay in `@vox-pop/shared`.
