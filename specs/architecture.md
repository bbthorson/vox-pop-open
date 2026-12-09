---
status: active
last_validated: 2026-12-09
---

# Architecture & Data Flow

## Three-Tier Topology

Vox Pop is organized into three architectural tiers — see [`data-separation.md`](data-separation.md) for the full model. This doc covers conventions that apply to whichever HTTP-serving deployable you're touching; the data-separation spec covers *what* lives where.

| Tier | Owns | Open source | Today's deployables |
| :--- | :--- | :--- | :--- |
| **Tier 1 — Antiphony** | Canonical records (posts, profiles), identity primitives, visibility rules, timed transcripts, audio storage | ✅ Open | External standalone `Antiphony` service (`api.antiphony.dev`) hosted in the independent `bbthorson/antiphony` repo (in-repo `apps/core-api/` was deleted in Stream 4 E2) |
| **Tier 2 — hosted services & BFF** | (a) **BFF Gateway** — composite read/write gateway, session authority. (b) **Doors** — channel adapters. (c) **Enrichments** — app-layer data. | ❌ Commercial | `apps/vox-pop-api/` (BFF Hono service on a Cloudflare Worker at `api.voxpop.audio` backed by Postgres / Neon / PGlite + R2); `apps/telephony/` (Twilio phone door on Cloudflare Worker `telephony.voxpop.audio`). CRM notes/tags + identity-merge live in the BFF at `/api/v1/people/*` |
| **Tier 3 — clients** | UI surfaces that read composed views from the BFF | Mixed | `apps/web/` (creator dashboard on Cloudflare Worker `inbox.voxpop.audio`), `apps/public/` (capture surface + marketing on Cloudflare Pages/Worker at `voxpop.audio`), `apps/mobile/` (Expo), `apps/embed/` (widget capture on Cloudflare Pages/Worker at `embed.voxpop.audio`) |

The open-core graduated to its own repository `bbthorson/antiphony` (2026-06-27). Legacy in-repo `apps/core-api` backend, `functions/`, and `apps/audio-rendition` have been deleted, and all clients route traffic through the Hono BFF (`apps/vox-pop-api`) which handles auth, composition, and calls `api.antiphony.dev` over HTTP.

**Implication for writing handlers in any tier:** the API conventions below (error shapes, versioned routes, Zod validation, rate limiting, request-id propagation) apply identically across all HTTP-serving deployables. Patterns established in the Hono BFF (`apps/vox-pop-api`) are the canonical reference; tier-2 services and apps/web mirror them.


## Client Surfaces & AT Protocol Posture

> **Decisions recorded 2026-06-18** (forward-looking — not all implemented yet).
> These set the target client topology and the AT Protocol stance the other
> specs hang off. Companion docs: [`archive/4c-atproto-prompts.md`](archive/4c-atproto-prompts.md)
> (publishing), [`auth-architecture.md`](auth-architecture.md) (identity),
> [`lexicons/README.md`](../lexicons/README.md) (record shapes),
> [`plan-d-repo-split.md`](plan-d-repo-split.md) (split sequencing).

### Four web products

`apps/web` no longer bundles the public pages — they were extracted into the
standalone `apps/public` app (the apps/public split, [`archive/apps-public-split.md`](archive/apps-public-split.md)).
The target is **four separate web products**, split in the order below
(cheapest/cleanest first). This is the concrete client decomposition behind
Plan D's split sequencing.

| Product | Rendering | Audience | Open-source posture | Notes |
| :--- | :--- | :--- | :--- | :--- |
| **Marketing site** | Astro 7 static + SSR (in `apps/public`) | Visitors | Closed | Deployed on Cloudflare Pages/Workers at `voxpop.audio` |
| **Public prompt viewer** | Astro 7 SSR (in `apps/public`) | Anyone | Most open-sourceable (reference client) | **Split complete** — extracted to `apps/public` (served at `voxpop.audio/@handle/promptId`). Feed + single-entity views. SEO + social unfurls matter. |
| **Dashboard** | Next.js App Router on Cloudflare Workers | Creators | Closed | Pure session-JWT client of the BFF (`api.voxpop.audio`). Served at `inbox.voxpop.audio`. |
| **Embed** | Interactive Vite SPA | Third-party sites | Open (mirrored) | Inline prompt + reply capture. Served at `embed.voxpop.audio`. |

### AT Protocol posture — projection + opt-in publish

- **Stance: projection, not a true AppView.** The public viewer reads
  the BFF's composition of the Antiphony projection (`api.antiphony.dev`), while posts are *additionally*
  published to the author's PDS opt-in (the Phase 4c path). You get real,
  portable lexicon records and published profiles **without running an AppView**.
- **True AppView is deferred**, gated on hosting/renting a PDS. Standing up
  firehose ingestion + an index + DID resolution + third-party blob serving is
  weeks of infra that *also* still leaves replies in the closed tier — low
  payoff pre-launch. The fixed lexicon shapes let the same viewer UI graduate to
  a true AppView later with no rework.
- **No self-hosted PDS for now.** A managed/rented PDS is the future
  friction-reliever (it would let signup mint a DID transparently); parked
  alongside the `standard.site` option (an ATProto *site-publishing* lexicon —
  also PDS-dependent, so same gate).

### Identity — DID-native creators, phone repliers

- **Creator accounts are DID-rooted.** A creator account is always created
  **DID-first** (AT Protocol OAuth; bring-your-own account while there's no
  hosted PDS); a phone number is an **optional linked secondary** attribute,
  never the entry point.
- **Repliers stay phone-based** (SMS OTP), lightweight, private — never required
  to hold an AT Protocol account. This preserves broad reply reach.

### Replies are not published

Replies are **private and never go on the network** — they carry premium AI
enrichment. The only reply-derived data on the public prompt record is an
aggregate **`replyCount`** (and optionally `lastReplyAt`). Each prompt's replies
live in an atproto space for that prompt, so access is Vox Pop's decision and
playback URLs are signed ([`organizations.md`](organizations.md) § 5). See
[`data-separation.md`](data-separation.md) § "Replies are NOT published".

## Routing Strategy (Web)
*   `(dashboard)`: The authenticated workspace at `/` — the Prompts, Inbox and Relationships tabs, driven by `?tab=` (`apps/web/src/app/(dashboard)/README.md`). `/dashboard` redirects to `/` (`apps/web/next.config.mjs`).
*   `(focus)`: Full-screen authenticated flows without the workspace chrome: `/onboard`, `/prompts/new`, `/settings/*`.
*   `(admin)`: The operator console at `/admin`, gated server-side by the BFF's `ADMIN_DIDS` allowlist ([`admin-dashboard.md`](admin-dashboard.md)).
*   `(auth)`: Unauthenticated auth entry pages (`/login`, `/dev-login`). The atproto OAuth callback is a same-origin API route under `apps/web/src/app/api/v1/atproto/`.
*   The `(public)` route group has been **deleted** from `apps/web` — public profile/prompt pages relocated to the standalone `apps/public` app (see [`archive/apps-public-split.md`](archive/apps-public-split.md)).

## Data Model (AT Protocol Style)
*   **Records (`...Record`):** Canonical data in Antiphony (e.g., `AudioPostRecord`). Contains *only* user input (text, title, embed, reply pointers, self-labels, createdAt) and PII-free metadata (opaque user IDs, tenancy).
*   **Views (`...View`):** Hydrated, client-facing shapes (e.g., `AudioPostView`). Contains the record content, hydrated author profile, hydrated embed (signed URLs + lifted transcripts), and per-viewer relationship/reply-gating state (`viewer: ViewerState`).
*   **Enrichment Records:** 
    *   *Platform Enrichment* (e.g., timed transcripts) is generated and stored under the Antiphony namespace (`dev.antiphony.audio.transcript` enrichment records) and lifted into the post's `embed.transcript` at read time.
    *   *App Enrichment* (sentiment / energy / engagement scores from Cloudflare's Clef model on Workers AI, CRM notes) is owned by the Vox Pop app, stored in Postgres / Neon (or in-process PGlite locally), and merged by the BFF at read time.
*   **Hydration:** Handled by the BFF (`apps/vox-pop-api`) server-side. The BFF fetches canonical posts from `api.antiphony.dev` over HTTP, fetches local app-enrichment records, and constructs the unified client views. Hydration runs in batch operations to avoid N+1 queries.
*   **Canonical URIs:** Posts are addressable by `at://` URIs whose authority is the DID that keeps them, never the person: `at://did:web:did.voxpop.audio/dev.antiphony.audio.post/<rkey>` for a personal prompt, `at://<org-did>/…` for an org's, and a reply-space URI for replies ([`organizations.md`](organizations.md) § 5). The person is the `authorId` / `authorDid` facet.

## API Data Flow
*   **REST Only:** All request handlers live in `apps/vox-pop-api/src/adapters/inbound/rest/*` (Hono routes) and are served from `api.voxpop.audio/api/v1/*` — never in Next.js/RSC components. The exceptions stay on apps/web: the session and atproto OAuth endpoints (`SAME_ORIGIN_PATHS` in `packages/bff-client/client.ts` is the list) and the browser's CSP report sink (`apps/web/src/app/api/v1/csp-report/route.ts`).
    *   *Why:* We want a single, clean REST API that can be documented (OpenAPI/Swagger) and used by all clients (web dashboard, mobile app, embed widget, telephony).
*   **Versioned Routes:** All product API routes live under `/api/v1/`. Dev/admin tooling stays at `/api/`.

## Strict Type Safety
*   **Zod is Mandatory:** Every database read and API input/output MUST be validated with Zod schemas from `packages/shared/api-codecs.ts`.
*   **No Raw Casts:** Never use `as User` or `any`.

## Schema Conventions
The shared types follow a **Record/View** pattern:
- **Records** (`packages/shared/types/records.ts` for users/profiles, `packages/shared/types/audio.ts` for Antiphony posts): Canonical data shapes. Field names match exactly.
- **Enrichment Records** (e.g. `TranscriptEnrichmentRecord` in `audio.ts` or `*EnrichmentRecord` in `records.ts`): Derived-data document shapes. Stored in specific namespaces to keep the canonical schemas clean.
- **Views** (`packages/shared/types/views.ts` for general profiles, `packages/shared/types/audio.ts` for `AudioPostView`): Hydrated, client-facing shapes that embed canonical records, add computed fields, and lift enrichment fields.
- **API Codecs** (`packages/shared/api-codecs.ts` for general endpoints, `packages/shared/types/audio.ts` / `api-codecs` for posts): Request/response validation schemas for API routes.

## Security Headers

**apps/web** — configured in `apps/web/next.config.mjs` (headers) and `apps/web/src/proxy.ts` (X-Frame-Options). Applies to the UI dashboard pages.

| Header | Value | Notes |
| :--- | :--- | :--- |
| Content-Security-Policy | Allowlists required script and asset origins | Reports violations to `POST /api/v1/csp-report` |
| Strict-Transport-Security | 2 years, includeSubDomains, preload | |
| X-Frame-Options | DENY (most routes) | |
| X-Content-Type-Options | nosniff | |
| Referrer-Policy | strict-origin-when-cross-origin | |
| Permissions-Policy | camera=(), microphone=(self), geolocation=() | |

**apps/vox-pop-api** (the BFF) and **Antiphony** render no HTML, so they run a much stricter API-tier policy: a global `securityHeaders` middleware sets CSP `default-src 'none'` + `frame-ancestors/base-uri/form-action 'none'`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, a locked-down `Permissions-Policy`, and `Cross-Origin-Resource-Policy: cross-origin`.

## Response Shapes

One unified envelope, discriminated by `success: boolean`. Enforced by `vox-pop/no-success-envelope-extras` (ESLint rule) plus the `errorEnvelope(c, ...)` helper.

### Success responses

```json
{ "success": true, "data": <payload> }
```

`data` is the entire payload. Use `data: null` for fire-and-forget responses (DELETE acks, mark-read, badge resets).

For paginated endpoints, `data` is `{ items: T[], nextCursor: string | null }` — the cursor nests INSIDE `data`.

### Error responses

```json
{
  "success": false,
  "error": { "message": "<message>", "code": "<optional-code>" },
  "requestId": "<uuid>"
}
```

`error` carries the payload; `requestId` stays top-level so it can be logged at the transport layer without parsing the body.

### Common HTTP status codes

| Code | Usage |
| :--- | :--- |
| 400 | Zod validation errors (includes `issues` array) |
| 401 | Unauthorized (missing/invalid session) |
| 403 | Forbidden (valid session, but no permission) |
| 404 | Resource not found |
| 409 | Conflict (e.g., handle already taken) |
| 429 | Rate-limit exceeded (returned by rate-limit middleware) |
| 500 | Internal error (details hidden in production) |

### Correlation ID

Every response from the BFF and Antiphony includes an `X-Request-ID` header. Inbound `X-Request-ID` headers are honored for cross-origin propagation; otherwise a UUID is minted. The BFF's error handler surfaces the same id in error response bodies. Structured logging is handled via Pino.

## Audio Retrieval & Upload

Audio blobs are fetched directly from Antiphony audio endpoints or Cloudflare R2 storage via signed URLs or direct content addresses. The BFF coordinates upload staging and reply submission, avoiding long-lived blob proxying through node memory.
