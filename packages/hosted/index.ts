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
//   - Hosted code MUST NOT import from any client app (`apps/web/`, etc.) —
//     the dependency arrow points client → hosted, never the other way.
//   - Services here stay storage-agnostic: they declare a `*Dependencies` port
//     and the deployable supplies the binding. Today that is `apps/vox-pop-api`
//     wired to Neon under `src/adapters/outbound/postgres/`.
//   - The old guardrail here granted this package free use of `firebase-admin`
//     and `firebase-functions`, as the deliberate asymmetry against the
//     provider-agnostic `packages/core/`. Both are gone: `packages/core` was
//     deleted in Stream 4 E2, and `firebase-admin` is now ESLint-banned
//     repo-wide because it does not run on workerd.
//
// --- People enrichment (first real hosted-tier code) ---
// CRM notes/tags + identity-merge over canonical people. Consumed by the BFF's
// `/api/v1/people` routes, which absorbed the standalone `apps/relationships`
// deployable. Storage-agnostic service + port; the Firebase binding lives in
// `apps/vox-pop-api/src/adapters/outbound/firebase/`.
// See specs/archive/people-enrichment-split.md.
export {
    PersonEnrichmentsService,
    personEnrichmentId,
    targetUidFromId,
    uidAlias,
    UID_ALIAS_PREFIX,
    type PersonNotes,
} from './services/person-enrichments';
export type {
    PersonEnrichmentsDependencies,
    PersonEnrichmentUpdate,
} from './ports/person-enrichments-dependencies';

// --- App-layer control-plane services (relocated from @antiphony/core in
// Stream 4 Phase A2). These are Vox Pop app concerns, not Antiphony platform
// services — they were misfiled in the open tier-1 package. Storage-agnostic
// services + ports; the concrete bindings live in `apps/vox-pop-api`.
// See specs/archive/vox-pop-bff.md.
export {
    ScreeningService,
    type ScreeningRuleInput,
    type ScreeningRuleUpdateInput,
} from './services/screening';
export type { ScreeningRuleDependencies } from './ports/screening-dependencies';

export {
    ConnectorConfigService,
    type ConnectorConfigInput,
} from './services/connector-config';
export type { ConnectorConfigDependencies } from './ports/connector-config-dependencies';

export { CallForwardingService } from './services/call-forwarding';
export type { CallForwardingDependencies } from './ports/call-forwarding-dependencies';

// OrganizationService relocated from @antiphony/core in Stream 4 Phase A3
// (organizations are an app concern). It absorbed the org/member/invite view
// hydration that used to live on the core HydrationService — so it's now
// self-contained on its own deps binding (no CoreServices). The concrete
// binding lives in `apps/vox-pop-api`.
export { OrganizationService } from './services/organizations';
export type { OrganizationDependencies } from './ports/organizations-dependencies';

// ReplyAppEnrichmentService (Stream 4 F4, "app-enrichment home") — the
// re-keyed-by-post-id successor to the legacy `ReplyEnrichmentRecord`
// cluster. Schema/port/service only at this point — no Firebase binding or
// route wiring yet. See `packages/shared/types/records.ts`'s
// `ReplyAppEnrichmentRecordSchema` doc comment for what's deliberately
// narrower than the legacy record, and why.
export { ReplyAppEnrichmentService } from './services/reply-app-enrichment';
export type {
    ReplyAppEnrichmentDependencies,
    ReplyAppEnrichmentUpdate,
} from './ports/reply-app-enrichment-dependencies';
