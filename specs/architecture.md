---
status: active
last_validated: 2026-08-11
---

# Architecture & Data Flow

## Three-Tier Topology

Vox Pop is organized into three architectural tiers — see [`data-separation.md`](data-separation.md) for the full model. This doc covers conventions that apply to whichever HTTP-serving deployable you're touching; the data-separation spec covers *what* lives where.

| Tier | Owns | Open source | Today's deployables |
| :--- | :--- | :--- | :--- |
| **Tier 1 — Antiphony** | Canonical records (posts, profiles), identity primitives, visibility rules, timed transcripts | ✅ Open | External standalone `Antiphony` service (`api.antiphony.dev`) hosted in the independent `bbthorson/antiphony` repo (in-repo `apps/core-api/` was deleted in Stream 4 E2) |
| **Tier 2 — hosted services & BFF** | (a) **BFF Gateway** — composite read/write gateway. (b) **Doors** — channel adapters. (c) **Enrichments** — derived app-layer data. | ❌ Commercial | `apps/vox-pop-api/` (BFF Hono service on Cloud Run at `api.voxpop.audio`); `functions/` (Cloud Functions, async/event-driven); `apps/telephony/` (Twilio phone door). CRM notes/tags + identity-merge fold into the BFF at `/api/v1/people/*` |
| **Tier 3 — clients** | UI surfaces that read composed views from the BFF | Mixed | `apps/web/` (dashboard), `apps/public/` (capture surface served at `prompts.voxpop.audio`), `apps/mobile/`, `apps/embed/` (widget capture) |

The open-core graduated to its own repository `bbthorson/antiphony` (2026-06-27). As part of the Stream 4 migration, the legacy in-repo `apps/core-api` backend was deleted in Stream 4 E2 (2026-07-14), and all clients route traffic through the Hono BFF (`apps/vox-pop-api`) which handles auth, composition, and calls `api.antiphony.dev` over HTTP.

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
standalone `apps/public` app (the apps/public split, `apps-public-split.md`).
The target is **four separate web products**, split in the order below
(cheapest/cleanest first). This is the concrete client decomposition behind
Plan D's split sequencing.

| Product | Rendering | Audience | Open-source posture | Notes |
| :--- | :--- | :--- | :--- | :--- |
| **Marketing site** | Static | Visitors | n/a | Deployed on Cloudflare Pages at `voxpop.audio` |
| **Public prompt viewer** | Next.js SSR/SSG (independent `vox-pop-prompts` backend) | Anyone | Most open-sourceable (reference client) | **Split complete** — extracted to `apps/public` (served at `prompts.voxpop.audio`). Feed + single-entity views. SEO + social unfurls matter. |
| **Dashboard** | CSR SPA | Creators | Closed | Pure bearer-token client of the BFF (`api.voxpop.audio`); no SEO. Served at `inbox.voxpop.audio`. |
| **Embed** | Interactive widget | Third-party sites | Open (mirrored) | Inline prompt + reply capture. Served at `embed.voxpop.audio`. |

**Auth is a cross-cutting *surface*, not a fifth product (yet):** a
popup-capable auth origin (`auth.voxpop.audio`) starts as a route/subdomain folded
into one of the above and only graduates to its own deployable later (same
trigger logic as Plan D).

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
  never the entry point. Going DID-native from day one **obviates the UID→DID
  migration** the lexicon notes list as future work.
- **Repliers stay phone-based** (SMS OTP), lightweight, private — never required
  to hold an AT Protocol account. This preserves broad reply reach.
- **Pre-launch reset:** today's Firestore is treated as **staging** and will be
  reset, so we can adopt DID-keyed identity with no migration. (Pre-launch, sole
  tester — safe.) The "Phone OTP for creators" model documented in
  `auth-architecture.md` reflects *current* implementation and remains accurate
  until this reset lands.

### Replies are not published

Replies are **private and never go on the network** — they carry premium AI
enrichment. The only reply-derived data on the public prompt record is an
aggregate **`replyCount`** (and optionally `lastReplyAt`). See
[`lexicons/README.md`](../lexicons/README.md) and
[`data-separation.md`](data-separation.md) § "Replies are NOT published".

## Routing Strategy (Web)
*   `(dashboard)`: Authenticated pages (`/dashboard`, `/settings`, `/new-prompt`).
*   `(auth)`: Unauthenticated auth entry pages (`/login`, `/dev-login`, `/complete-atproto-login`).
*   The `(public)` route group has been **deleted** from `apps/web` — public profile/prompt pages relocated to the standalone `apps/public` app (see `apps-public-split.md`).

## Data Model (AT Protocol Style)
*   **Records (`...Record`):** Canonical data in Antiphony (e.g., `AudioPostRecord`). Contains *only* user input (text, title, embed, reply pointers, self-labels, createdAt) and PII-free metadata (opaque user IDs, tenancy).
*   **Views (`...View`):** Hydrated, client-facing shapes (e.g., `AudioPostView`). Contains the record content, hydrated author profile, hydrated embed (signed URLs + lifted transcripts), and per-viewer relationship/reply-gating state (`viewer: ViewerState`).
*   **Enrichment Records:** 
    *   *Platform Enrichment* (e.g., timed transcripts) is generated and stored under the Antiphony namespace (`dev.antiphony.audio.transcript` enrichment records) and lifted into the post's `embed.transcript` at read time.
    *   *App Enrichment* (sentiment, summaries, CRM notes) is owned by the Vox Pop app, stored in the local Firestore sibling namespace (e.g., `enrichments/replies/items/{id}` keyed/re-keyed by post URI), and merged by the BFF at read time.
*   **Hydration:** Handled by the BFF (`apps/vox-pop-api`) server-side. The BFF fetches canonical posts from `api.antiphony.dev` over HTTP, fetches local app-enrichment records, and constructs the unified client views. Hydration must run in batch operations to avoid N+1 HTTP/Firestore calls.

    ```typescript
    // BFF coordinates parallel batch requests:
    const posts = await antiphonyClient.listPosts(query);
    const enrichmentMap = await enrichmentService.batchGetForUris(posts.map(p => p.uri));
    const views = mergePostsAndEnrichment(posts, enrichmentMap);
    ```
*   **Canonical URIs:** All social objects (Posts, Profiles) are addressable via portable, content-addressed `at://` URIs (e.g., `at://<user-did>/dev.antiphony.audio.post/<record-id>`).

## API Data Flow
*   **REST Only:** No Next.js Server Actions (`use server`). All request handlers live in `apps/vox-pop-api/src/adapters/inbound/rest/*` (Hono routes) and are served from `api.voxpop.audio/api/v1/*` — never in Next.js/RSC components.
    *   *Why:* We want a single, clean REST API that can be documented (OpenAPI/Swagger) and used by all clients (web dashboard, mobile app, embed widget, telephony).
*   **Versioned Routes:** All product API routes live under `/api/v1/`. Dev/admin tooling stays at `/api/`.

## Strict Type Safety
*   **Zod is Mandatory:** Every database read and API input/output MUST be validated with Zod schemas from `packages/shared/api-codecs.ts`.
*   **No Raw Casts:** Never use `as User` or `any`.

## Schema Conventions
The shared types follow a **Record/View** pattern:
- **Records** (`packages/shared/types/records.ts` for users/profiles, `packages/shared/types/audio.ts` for Antiphony posts): Canonical data shapes. Field names match exactly.
- **Enrichment Records** (e.g. `TranscriptEnrichmentRecord` in `audio.ts` or legacy `*EnrichmentRecord` in `records.ts`): Derived-data document shapes. Stored in specific namespaces to keep the canonical schemas clean.
- **Views** (`packages/shared/types/views.ts` for general profiles, `packages/shared/types/audio.ts` for `AudioPostView`): Hydrated, client-facing shapes that embed canonical records, add computed fields, and lift enrichment fields.
- **API Codecs** (`packages/shared/api-codecs.ts` for general endpoints, `packages/shared/types/audio.ts` / `api-codecs` for posts): Request/response validation schemas for API routes.

## Security Headers

**apps/web** — configured in `apps/web/next.config.mjs` (headers) and `apps/web/src/middleware.ts` (X-Frame-Options). Applies to the UI dashboard pages.

| Header | Value | Notes |
| :--- | :--- | :--- |
| Content-Security-Policy | Allowlists Firebase, Google, reCAPTCHA domains | Reports violations to `POST /api/v1/csp-report` |
| Strict-Transport-Security | 2 years, includeSubDomains, preload | |
| X-Frame-Options | DENY (most routes) | |
| X-Content-Type-Options | nosniff | |
| Referrer-Policy | strict-origin-when-cross-origin | |
| Permissions-Policy | camera=(), microphone=(self), geolocation=() | |

**apps/vox-pop-api** (the BFF) and **Antiphony** render no HTML, so they run a much stricter API-tier policy rather than cloning apps/web's: a global `secureHeaders` middleware (like the one in `apps/vox-pop-api/src/middleware/security-headers.ts`) sets CSP `default-src 'none'` + `frame-ancestors/base-uri/form-action 'none'`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, a locked-down `Permissions-Policy`, and `Cross-Origin-Resource-Policy: cross-origin` (to allow credentialed reads).

## Response Shapes

One unified envelope, discriminated by `success: boolean`. Established across the envelope-Phase-0-through-5 migration (PRs #436–#444) and enforced going forward by `vox-pop/no-success-envelope-extras` (an ESLint rule in `eslint-rules/`) plus the `errorEnvelope(c, ...)` helper that every error site routes through. The canonical reference is the API envelope contract; this section is the short version.

### Success responses

```json
{ "success": true, "data": <payload> }
```

`data` is the entire payload. Use `data: null` for fire-and-forget responses (DELETE acks, mark-read, badge resets).

For paginated endpoints, `data` is `{ items: T[], nextCursor: string | null }` — the cursor nests INSIDE `data`, NOT as a sibling of `success`. The nesting is load-bearing: every endpoint unwraps via the same `unwrapEnvelope` helper, and treating `nextCursor` as a sibling would break the uniform shape.

### Error responses

```json
{
  "success": false,
  "error": { "message": "<message>", "code": "<optional-code>" },
  "requestId": "<uuid>"
}
```

`error` carries the payload; `requestId` stays top-level so it can be logged at the transport layer without parsing the body. Optional `error.code` is a stable identifier for clients that branch on error type without string-matching. Optional `error.issues` carries the Zod issue list for validation failures; `error.details` carries dev-mode internals.

Both `unwrapEnvelope` in `apps/web/src/lib/api/envelope.ts` (and the `apps/mobile/src/lib/envelope.ts` mirror) read `body.error.message` on failure and throw `ApiError(status, message)`.

### Carve-outs

A handful of endpoints intentionally don't conform to the envelope:

- `GET /api/v1/audio` returns a 302 redirect to a signed GCS URL, not JSON.
- `POST /api/v1/audio/upload-pending` returns a bare `{ pendingId }` — anonymous embed-flow endpoint, residual pre-envelope shape.
- Telephony's SIP webhooks return `text/xml` (TwiML) for Twilio to interpret.
- `POST /api/v1/csp-report` and `DELETE /users/me/call-forwarding` (telephony) return `204 No Content` with no body.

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

Every response from the BFF and Antiphony includes an `X-Request-ID` header. Inbound `X-Request-ID` headers are honored for cross-origin propagation; otherwise a UUID is minted. The BFF's error handler surfaces the same id in error response bodies.

Structured logging: Pino in the Hono BFF and Antiphony. Both emit JSON that Cloud Logging parses natively; `requestId` is a first-class field.

## Rate Limiting

Shared Firestore-backed rate limiter, installed as Hono middleware on the BFF and Antiphony service per-route:

```typescript
import { rateLimit, RATE_LIMITS } from '../middleware/rate-limit.js';
app.get('/some/path', rateLimit(RATE_LIMITS.read), async (c) => { ... });
```

**Presets**: `write` (10/15min), `read` (60/min), `auth` (5/min), `hourly` (20/hr), `sensitive` (5/hr), `burst` (20/min), `standard` (10/min).

**IP extraction:** Uses the rightmost `X-Forwarded-For` IP (set by the trusted reverse proxy). Rejects private/loopback IPs.

**Circuit breaker:** After 5 consecutive systemic Firestore failures (UNAVAILABLE, INTERNAL, etc.), rate limiting is skipped for 30 seconds (fail-open).

## Audio Retrieval & Upload (Signed URLs)

Audio files (blobs) are fetched and uploaded directly between the client and Google Cloud Storage (CDN) using time-limited signed URLs (usually 1-hour expiry). The BFF retrieves these signed URLs from the Antiphony service (which interfaces with the audio storage bucket) and returns them in the view metadata, avoiding proxying heavy audio bytes through the node process.
