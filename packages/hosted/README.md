# @vox-pop/hosted

Domain services library for Vox Pop app-layer logic. It contains storage-agnostic business services and port definitions consumed by the BFF composition gateway (`apps/vox-pop-api`).

---

## Purpose & Scope

`@vox-pop/hosted` houses the proprietary application-tier business logic:
- **Person Enrichments**: CRM notes, tags, and identity-merge state (`PersonEnrichmentsService`).
- **Call Screening**: Caller allowlist and call filtering rules (`ScreeningService`).
- **Connector Config**: Configuration and lifecycle control plane for ingress doors (`ConnectorConfigService`).
- **Call Forwarding**: Carrier setup, dial codes, and forwarding instructions (`CallForwardingService`).
- **Organizations**: Org workspace management, membership, roles, and invites (`OrganizationService`).
- **Reply App Enrichment**: App-layer sentiment, scoring, and metadata (`ReplyAppEnrichmentService`).

This package is a **library, not a deployable service**. Outbound database adapters (Postgres / PGlite / Firebase) and inbound HTTP route handlers live in the BFF gateway (`apps/vox-pop-api`).

---

## Exported Services & Ports

| Service | Responsibility | Port / Dependencies |
| :--- | :--- | :--- |
| `PersonEnrichmentsService` | Viewer-scoped CRM notes, tags, and alias merge mappings | `PersonEnrichmentsDependencies` |
| `ScreeningService` | Rules engine for screening incoming calls and replies | `ScreeningRuleDependencies` |
| `ConnectorConfigService` | Control plane for managing connector configurations and statuses | `ConnectorConfigDependencies` |
| `CallForwardingService` | Line-type and forwarding instructions management | `CallForwardingDependencies` |
| `OrganizationService` | Multi-user organizations, memberships, invites, and hydration | `OrganizationDependencies` |
| `ReplyAppEnrichmentService` | Reply-level app enrichments (scoring, tagging, summary) | `ReplyAppEnrichmentDependencies` |

---

## Architectural Rules

1. **Storage Agnostic**: Services accept dependency ports (`*Dependencies`) and perform pure domain logic. They do not instantiate database clients directly.
2. **Inward Dependencies Only**: May import shared schemas from `@vox-pop/shared`. Must never import from UI clients (`apps/web`, `apps/mobile`, `apps/public`) or the server framework directly.
3. **App Tier Only**: Canonical protocol records (posts, profiles, blobs) belong to Antiphony (`api.antiphony.dev`). This package models app-specific enhancements.
