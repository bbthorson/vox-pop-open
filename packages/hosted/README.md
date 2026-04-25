# @vox-pop/hosted

> **Status:** placeholder. The hosted-tier code physically lives in [`functions/`](../../functions/) today. This package exists as a workspace target for an eventual relocation — not yet executed.

The closed-source enrichment tier of Vox Pop. Reserved for:

- Transcription (Gemini)
- Voice isolation (ElevenLabs / Meta SAM Audio)
- Scoring / sentiment / AI labels
- Social video generation
- SIP call ingestion (Twilio webhooks)
- Any future consumer-product code that's not open-source

This package is **closed-source** — it does not travel with the Phase 4b open-source carve-out. It stays in this monorepo alongside `apps/web/`, `apps/mobile/`, and `functions/`.

## Current state (post Phase 4a)

The decoupling-migration project (Phase 1–4) has already separated the hosted tier from the open core architecturally:

- `apps/core-api` (open) is a Hono service serving `/api/v1/*`. It has zero `functions/` imports.
- `functions/` (closed) is Cloud Functions, fired by Firestore triggers. It has zero `apps/web` / `apps/core-api` imports.

So at the dependency-graph level, hosted is already cleanly isolated. What's missing is **physical relocation** of the code into this `packages/hosted/` directory — that requires reworking Firebase Functions' deployment config (the `bundled-shared` indirection in `functions/package.json`) and isn't worth doing on its own.

Trigger for actual relocation:

1. Hosted needs to run outside Cloud Functions (e.g., Cloud Run for GPU workloads or longer-running jobs).
2. Or: a self-host deployment lands that bundles the hosted tier as an opt-in package.

Until then, code stays in `functions/`.

## Rules (for when code starts migrating)

1. **No `apps/web/` or `apps/mobile/` imports.** The dependency arrow points client → open-core ← hosted, never the other way. ESLint enforces this.
2. **Consume events via the open-core service-trigger contract.** Hosted reacts to records written by core; it doesn't write to core's surface area directly except via the API layer.
3. **Write enrichment results via core's REST API** (`POST /api/v1/.../enrichments/:id` or similar), NOT via direct Firestore writes. Preserves the network-shaped interface even when both run in-process.
4. **Shared types stay in [`@vox-pop/shared`](../shared/).** Don't duplicate them here. (Note: hosted IS allowed to import shared types — only the open-core packages are barred from importing FROM hosted.)
