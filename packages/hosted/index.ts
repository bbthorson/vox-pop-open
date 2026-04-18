// @vox-pop/hosted — the closed-source enrichment tier.
//
// This package is intentionally empty at Phase 2 landing. It exists as the
// structural home for hosted-only code — transcription, voice isolation,
// scoring, social video generation, SIP ingestion, and any future consumer
// products. See `specs/decoupling-migration.md`.
//
// Current physical location of the hosted code: `functions/` (Cloud Functions
// for Firebase). That directory has zero apps/web imports — it's already
// architecturally the hosted tier. Relocating it into this package is a
// separate task from establishing the workspace boundary, because Firebase
// Functions deployment is sensitive to directory layout (note the
// `bundled-shared` indirection in `functions/package.json`). The move will
// happen when either (a) the hosted tier needs to run outside Cloud Functions,
// or (b) Phase 4 (core extraction) begins.
//
// Guardrails:
//   - Unlike `packages/core/`, this package MAY import from `firebase-admin`,
//     `firebase-functions`, or any other Firebase SDK. That's the intended
//     asymmetry: core is provider-agnostic, hosted is free to be specific.
//   - Hosted code MUST NOT import from `apps/web/` or `apps/mobile/` — the
//     dependency arrow points client → core ← hosted, never the other way.
//   - Hosted consumes core events via `EventPublisher` (defined in
//     `packages/core/`); writes results back via core's REST API rather than
//     direct database access.
//
// Until the physical relocation lands, this file is a placeholder.
export {};
