# @vox-pop/shared

> Shared type definitions, Zod schemas, auth token codecs, and validation codecs shared across every tier in this monorepo — `apps/vox-pop-api`, `apps/web`, `apps/public`, `apps/mobile`, and `apps/telephony`.
>
> **License:** MIT. **Status:** Stable workspace contracts package.

---

## What lives here

### `types/records.ts`
Database document and storage schemas (users, channels, screening rules, organizations, connector configs, enrichments).

### `types/views.ts`
Hydrated client-facing presentation schemas. A `View` carries the underlying record plus author, stats, and viewer-scoped state.

### `types/audio.ts`
Antiphony post schemas (`AudioPostRecord`, `AudioPostView`, embeds, and transcripts) mirroring the platform contract.

### `api-codecs.ts`
Zod request and response codecs for API endpoints. Single source of truth for payload validation consumed by both server route handlers and client callers.

### `auth-tokens.ts`
Session policies, token claim schemas, audience definitions, and duration constants.

### `errors.ts`
Typed `ServiceError` subclasses (`NotFoundError`, `ForbiddenError`, `ConflictError`, `ValidationError`).

### `utils/`
Pure projection and utility functions (date helpers, phone formatters, sanitization). Zero I/O.

---

## Rules

1. **Zero Runtime Dependencies on Frameworks or Databases**: No dependencies on Next.js, Hono, React, or database drivers. Portable TypeScript + Zod only.
2. **Records vs. Views vs. Codecs Separation**: Stored records, hydrated response views, and wire codecs represent distinct contracts.
3. **Strict Schema Evolution**: Widening schemas with `.optional()` / `.default()` ensures forward compatibility across all clients.

---

## Relation to `@antiphony/shared`

- **`@antiphony/shared` (upstream on npm)**: The published open-core protocol and AT Protocol lexicon contracts defined in `bbthorson/antiphony`.
- **`@vox-pop/shared` (this package)**: Workspace-local contracts carrying app-layer schemas and view compositions on top of the platform protocol.
