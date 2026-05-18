# Architecture & Data Flow

## Three-Tier Topology

Vox Pop is organized into three architectural tiers — see [`data-separation.md`](data-separation.md) for the full model. This doc covers conventions that apply to whichever HTTP-serving deployable you're touching; the data-separation spec covers *what* lives where.

| Tier | Owns | Open source | Today's deployables |
| :--- | :--- | :--- | :--- |
| **Tier 1 — core-api** | Canonical records (prompts, replies, public profiles), identity primitives, visibility rules | ✅ Open | `apps/core-api/` (Hono on Firebase App Hosting) |
| **Tier 2 — hosted services** | Doors (channel adapters) AND enrichments (derived data over canonical records) | ❌ Commercial | `functions/` (Cloud Functions, async/event-driven); `apps/telephony/` (scaffolded PR-E2, business logic moves in PR-E3/E4); future `apps/identity/`, `apps/billing/` for real-time HTTP work |
| **Tier 3 — clients** | UI surfaces that read tier 1 + tier 2 and render views | Mixed | `apps/web/` (dashboard + public pages + the web-recording door), `apps/mobile/`, future `apps/embed/` |

Phase 4a (apps/web → apps/core-api migration) completed 2026-04-21; see [`decoupling-migration.md`](decoupling-migration.md) for the migration history. apps/web no longer hosts canonical `/api/v1/*` routes that mirror core-api — the surviving routes there are apps/web-only (auth, atproto OAuth, CSP, notifications, webhooks, IVR config, plus a few hybrid orchestration endpoints).

**Implication for writing handlers in any tier:** the API conventions below (error shapes, versioned routes, Zod validation, rate limiting, request-id propagation) apply identically across all HTTP-serving deployables. Patterns established in core-api are the canonical reference; tier-2 services and apps/web mirror them.

## Routing Strategy (Web)
*   `(public)`: Public pages (e.g., `/[handle]` for replying).
*   `(dashboard)`: Authenticated pages (`/dashboard`, `/settings`, `/new-prompt`).

## Data Model (AT Protocol Style)
*   **Records (`...Record`):** Raw data in Firestore (source of truth). Contains *only* user input, timestamps, and owner IDs.
*   **Views (`...View`):** Hydrated data for UI. Contains the Record, plus Author profile, counts, and viewer states.
*   **Enrichment Records (`...EnrichmentRecord`):** Tier-2-owned derived state, stored in a sibling Firestore namespace at `enrichments/<resource>/items/{id}`. Lifted into the matching View at hydration time when the viewer has authoring privileges. See [`data-separation.md`](data-separation.md) § 3 for the storage strategy.
*   **Hydration:** MUST use `HydrationService` (`packages/core/services/hydration.ts`) to convert Records to Views. Never hydrate in loops — batch-fetch authors/counts/enrichments once, then zip, to avoid N+1 Firestore reads. The hydrator's `includePrivateData` flag controls whether enrichments are fetched (only true for author-tier viewers).

    ```typescript
    // ❌ Wrong — N+1 reads, one per record
    const views = await Promise.all(
      records.map(r => hydrationService.hydratePrompt(r))
    );

    // ✅ Right — single batched call
    const views = await hydrationService.hydratePrompts(records);
    ```
*   **Canonical URIs:** All social objects (Prompts, Messages) are addressable via a canonical URI (e.g., `at://<user-did>/<collection>/<record-id>`).

## API Data Flow
*   **REST Only:** No Next.js Server Actions (`use server`). All request handlers live in either `apps/web/src/app/api/*` (Next.js Route Handlers) or `apps/core-api/src/adapters/inbound/rest/*` (Hono routes) — never in RSC components.
    *   *Why:* We want a standard REST API that can be documented (Swagger) and used by other clients (mobile, embed, third-party).
*   **Versioned Routes:** All product API routes live under `/api/v1/`. Dev/admin tooling stays at `/api/`.
*   **Cross-tier parity:** a route ported from apps/web to core-api keeps the same path, method, request shape, and response shape. Only the URL origin changes. Behavior-preserving refactors (e.g., moving orchestration from handler into service) happen once, in the core-api port — they don't bifurcate the wire contract.

## Strict Type Safety
*   **Zod is Mandatory:** Every database read and API input/output MUST be validated with Zod schemas from `packages/shared/api-codecs.ts`.
*   **No Raw Casts:** Never use `as User` or `any`.

## Schema Conventions
The shared types follow a **Record/View** pattern:
- **Records** (`packages/shared/types/records.ts`): Raw Firestore document shapes for canonical (tier-1) data. Field names match exactly.
- **Enrichment Records** (`packages/shared/types/records.ts`, `*EnrichmentRecord` suffix): Tier-2 derived-data document shapes. Stored at `enrichments/<resource>/items/{id}`. Separate from canonical records to keep the open-core schema clean.
- **Views** (`packages/shared/types/views.ts`): Hydrated, client-facing shapes that embed canonical records, add computed fields, and lift author-only enrichment fields to the top level (only populated when the viewer has authoring privileges).
- **API Codecs** (`packages/shared/api-codecs.ts`): Request/response validation schemas for API routes.

## Security Headers

**apps/web** — configured in `apps/web/next.config.mjs` (headers) and `apps/web/src/middleware.ts` (X-Frame-Options). Applies to the UI surface and the apps/web-only `/api/v1/*` routes (auth, atproto OAuth, notifications, webhooks, etc.) that didn't migrate to core-api.

| Header | Value | Notes |
| :--- | :--- | :--- |
| Content-Security-Policy | Allowlists Firebase, Google, reCAPTCHA domains | Reports violations to `POST /api/v1/csp-report` |
| Strict-Transport-Security | 2 years, includeSubDomains, preload | |
| X-Frame-Options | DENY (most routes) | Omitted on `/:handle/:promptId` for embed widget |
| X-Content-Type-Options | nosniff | |
| Referrer-Policy | strict-origin-when-cross-origin | |
| Permissions-Policy | camera=(), microphone=(self), geolocation=() | |

**apps/core-api** and future tier-2 services (`apps/telephony/` etc.) — no HTML rendering, so the CSP / X-Frame-Options / Permissions-Policy needs are different. A narrower CSP (API-tier: no inline scripts, no third-party embeds) is a Post-4a Follow-up per [`decoupling-migration.md`](decoupling-migration.md) — apps/web's policy is too permissive to clone verbatim to the API origin.

## Response Shapes

Two distinct response patterns. **Both apply to both apps/web and apps/core-api handlers** — they are the unified wire contract.

### Success responses

```json
{ "success": true, "data": <payload> }
```

List endpoints may add a top-level `nextCursor: string | null` alongside `data`. Zod-validated envelopes at the HTTP transport layer (see [`server-proxy-http.ts`](../apps/web/src/lib/api/server-proxy-http.ts)) are lenient about additional top-level fields by default.

### Error responses — two shapes, two origins

| Shape | When it's returned | Example |
| :--- | :--- | :--- |
| `{ "success": false, "error": "<message>" }` | Handler **returned** the response — a successful invocation that didn't find the resource or rejected the input. Handler controls the status code. | 404 for missing resource; 400 for a query-param validation failure |
| `{ "status": "error", "message": "<msg>", "requestId": "<uuid>" }` | Handler or middleware **threw** an error caught by the centralized error handler (`withErrorHandler` in apps/web, `onError` middleware in apps/core-api). | 500 for unhandled exceptions; 400 for a thrown ZodError; typed `ServiceError` subclasses (401/403/404/409/etc.) from the service layer |

Both shapes are intentional, not drift. Handlers use the first shape when they *know* the failure is part of normal operation (e.g., "this handle doesn't resolve"); the middleware shape is reserved for errors that propagate out of application logic, where the `requestId` is needed for support correlation. Zod error responses include an `issues` array for validators that use `.safeParse`.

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

Every response from apps/core-api includes an `X-Request-ID` header. Inbound `X-Request-ID` headers are honored (for cross-origin propagation from apps/web's RSC fetches); otherwise a UUID is minted. Apps/web's `withErrorHandler` surfaces the same id in error response bodies. Once the flip lands, this header carries RSC-side correlation across the origin boundary.

Structured logging: Winston in apps/web, pino in apps/core-api. Both emit JSON that Cloud Logging parses natively; `requestId` is a first-class field in both.

## Rate Limiting

Shared Firestore-backed rate limiter, ported to both tiers with the same preset configs:

- **apps/web**: `rateLimit(req, RATE_LIMITS.<preset>)` — wraps the Next.js handler, returns a 429 NextResponse on limit.
- **apps/core-api**: `rateLimit(RATE_LIMITS.<preset>)` as Hono middleware — installed per-route (no global rate limit).

```typescript
// apps/web
import { rateLimit, RATE_LIMITS } from '@/lib/api/rate-limit';
const rateLimitResult = await rateLimit(req, RATE_LIMITS.write); // 10 req/15min
if (rateLimitResult) return rateLimitResult;

// apps/core-api
import { rateLimit, RATE_LIMITS } from '../middleware/rate-limit.js';
app.get('/some/path', rateLimit(RATE_LIMITS.read), async (c) => { ... });
```

**Presets** (identical in both tiers): `write` (10/15min), `read` (60/min), `auth` (5/min), `hourly` (20/hr), `sensitive` (5/hr), `burst` (20/min), `standard` (10/min).

**IP extraction:** Uses the rightmost `X-Forwarded-For` IP (set by the trusted reverse proxy). Rejects private/loopback IPs.

**Circuit breaker:** After 5 consecutive **systemic** Firestore failures (UNAVAILABLE, INTERNAL, etc.), rate limiting is skipped for 30 seconds (fail-open). Per-request contention errors (`ABORTED`, `FAILED_PRECONDITION`) from transaction conflicts do NOT count toward the circuit threshold — otherwise a single hot IP could trip the global circuit by hammering their own bucket.

**Shared Firestore collection** — both backends currently write to `rate_limits/{ratelimit_<ip>}`, so a burst from one backend's origin temporarily affects the other's bucket. Per-tier collection split is a Post-4a Follow-up.

## Audio Proxy (Signed URLs)

`GET /api/v1/audio?url={encodedAudioUrl}` generates time-limited signed URLs for stored audio files. Validates the storage path prefix (`audio/`, `prompts/`, `replies/`) and checks prompt existence for reply audio. Returns a 302 redirect to the signed URL (1-hour expiry). Lives in apps/core-api. See [`signed-url-migration.md`](signed-url-migration.md) for the migration history.
