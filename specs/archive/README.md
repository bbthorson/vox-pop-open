# Archived Specs

Completed migrations and executed plans, kept for runbook and historical context.

These documents describe work that has **fully shipped**. They are preserved so the rationale, data models, and migration paths can be re-derived. Active plans and design proposals live in `specs/` (and in-progress proposals in `specs/drafts/` or `specs/future/`).

---

## Catalog of Archived Specs

| Document | Scope & Historical Context |
| :--- | :--- |
| [`4c-atproto-prompts.md`](4c-atproto-prompts.md) | AT Protocol prompt publishing specification (Phase 4c). |
| [`ai-enrichment-split.md`](ai-enrichment-split.md) | Extracted 15 AI-derived fields into the `enrichments/replies/items/{id}` namespace. |
| [`antiphony.md`](antiphony.md) | Antiphony platform rebranding and architecture split plan. |
| [`antiphony-data-model.md`](antiphony-data-model.md) | The 2026-06 design session behind the `dev.antiphony.*` model; built since in `bbthorson/antiphony`, which is authoritative. Archived 2026-10-11. |
| [`antiphony-contract-adoption.md`](antiphony-contract-adoption.md) | Retired Vox Pop's forked copy of the protocol contract in favour of `@antiphony/shared` (executed 2026-09-05, at 0.5.0). What still holds is in `CLAUDE.md` § 1 and `packages/shared/types/audio.contract.test.ts`. Archived 2026-11-05. |
| [`antiphony-roadmap.md`](antiphony-roadmap.md) | Roadmap for Antiphony protocol and service development. |
| [`apps-public-split.md`](apps-public-split.md) | Separation of public prompt capture and marketing pages from `apps/web`. |
| [`auth-credential-collapse.md`](auth-credential-collapse.md) | Consolidated browser tokens and session cookies into a single JWT + refresh token model (shipped 2026-08-12). |
| [`channels-2026-06.md`](channels-2026-06.md) | The 2026-06 channels design: an inbound/outbound spine for settings over the connector control-plane. Its read-only strip shipped and was removed 2026-10-28. Superseded by `specs/channels.md`. |
| [`cloud-functions.md`](cloud-functions.md) | Legacy Cloud Functions architecture (`functions/` deleted 2026-08-15; enrichment moved into BFF). |
| [`dashboard-list-controls.md`](dashboard-list-controls.md) | Sort and filter controls design for dashboard feeds. |
| [`decoupling-migration.md`](decoupling-migration.md) | Phase-by-phase migration plan for extracting core-api and Hono services. |
| [`embed-open-source-mirror.md`](embed-open-source-mirror.md) | The one-way public mirror of the embed widget (`bbthorson/vox-pop-embed`), 2026-10-18. Retired 2026-12-23 when the whole monorepo went public. |
| [`handle-rename-orphan-fix.md`](handle-rename-orphan-fix.md) | Fixed orphaned handle documents on rename via atomic deletes. |
| [`organizations-2026-09.md`](organizations-2026-09.md) | The org design before 2026-10-11 (app-only orgs, the shared-audience model, the 2026-08 spaces research). Superseded by `specs/organizations.md`. |
| [`people-enrichment-split.md`](people-enrichment-split.md) | Data separation design for CRM notes, tags, and identity merges. |
| [`people-lexicon-prior-art.md`](people-lexicon-prior-art.md) | Research on AT Protocol contact and relationship lexicon designs. |
| [`plan-a-core-api-contract.md`](plan-a-core-api-contract.md) | Protocol contracts and boundary lock for API tiers. |
| [`plan-b-connector-boundaries.md`](plan-b-connector-boundaries.md) | Connector control-plane and ingress boundaries specification. |
| [`plan-c-docs-diataxis.md`](plan-c-docs-diataxis.md) | Documentation restructuring into Diátaxis framework. |
| [`replies-feed-inbox.md`](replies-feed-inbox.md) | Unified replies inbox feed aggregation. |
| [`signed-url-migration.md`](signed-url-migration.md) | Locked storage behind signed URLs and revoked legacy tokens. |
| [`stream4-f7-execution.md`](stream4-f7-execution.md) | Execution log for decommissioning legacy core-api and migrating to the BFF. |
| [`stream4-forward-plan.md`](stream4-forward-plan.md) | Stream 4 integration roadmap between BFF and Antiphony. |
| [`vox-pop-bff.md`](vox-pop-bff.md) | Architecture proposal for Hono BFF composition service. |
