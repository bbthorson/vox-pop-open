# Architecture & Data Flow

## Routing Strategy (Web)
*   `(public)`: Public pages (e.g., `/[handle]` for replying).
*   `(dashboard)`: Authenticated pages (`/dashboard`, `/settings`, `/new-prompt`).

## Data Model (AT Protocol Style)
*   **Records (`...Record`):** Raw data in Firestore (source of truth). Contains *only* user input, timestamps, and owner IDs.
*   **Views (`...View`):** Hydrated data for UI. Contains the Record, plus Author profile, counts, and viewer states.
*   **Hydration:** MUST use `HydrationService` (`src/services/hydration.ts`) in the service layer to convert Records to Views. Never hydrate in loops — batch-fetch authors/counts once, then zip, to avoid N+1 Firestore reads.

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
*   **REST Only:** No Next.js Server Actions (`use server`). All logic lives in `apps/web/src/app/api/...`.
    *   *Why:* We want a standard REST API that can be documented (Swagger) and used by other clients.
*   **Versioned Routes:** All product API routes live under `/api/v1/`. Dev/admin tooling stays at `/api/`.

## Strict Type Safety
*   **Zod is Mandatory:** Every database read and API input/output MUST be validated with Zod schemas from `packages/shared/api-codecs.ts`.
*   **No Raw Casts:** Never use `as User` or `any`.

## Schema Conventions
The shared types follow a **Record/View** pattern:
- **Records** (`types/records.ts`): Raw Firestore document shapes. Field names match exactly.
- **Views** (`types/views.ts`): Hydrated, client-facing shapes that embed records and add computed fields.
- **API Codecs** (`api-codecs.ts`): Request/response validation schemas for API routes. 

## Security Headers

Configured in `next.config.mjs` (headers) and `middleware.ts` (X-Frame-Options):

| Header | Value | Notes |
| :--- | :--- | :--- |
| Content-Security-Policy | Allowlists Firebase, Google, reCAPTCHA domains | Reports violations to `POST /api/v1/csp-report` |
| Strict-Transport-Security | 2 years, includeSubDomains, preload | |
| X-Frame-Options | DENY (most routes) | Omitted on `/:handle/:promptId` for embed widget |
| X-Content-Type-Options | nosniff | |
| Referrer-Policy | strict-origin-when-cross-origin | |
| Permissions-Policy | camera=(), microphone=(self), geolocation=() | |

## Error Handling
All API routes use the `withErrorHandler` wrapper from `src/lib/api/withErrorHandler.ts`.
Errors include a `requestId` (correlation ID) for tracing. Structured logging via Winston.

**Standard Error Response Shape:**
```json
{ "status": "error", "message": "Human readable message", "requestId": "a1b2c3d4" }
```

**HTTP Status Codes:**
| Code | Usage |
| :--- | :--- |
| 400 | Zod validation errors (includes `issues` array) |
| 401 | Unauthorized (missing/invalid session) |
| 403 | Forbidden (valid session, but no permission) |
| 404 | Resource not found |
| 409 | Conflict (e.g., handle already taken) |
| 500 | Internal error (details hidden in production) |

## Rate Limiting
Protect sensitive endpoints (Prompts, Notes) using `rateLimit()` from `src/lib/api/rate-limit.ts` with preset configs:

```typescript
import { rateLimit, RATE_LIMITS } from '@/lib/api/rate-limit';

const rateLimitResult = await rateLimit(req, RATE_LIMITS.write); // 10 req/15min
if (rateLimitResult) return rateLimitResult;
```

**IP extraction:** Uses the rightmost `X-Forwarded-For` IP (set by the trusted reverse proxy). Rejects private/loopback IPs.

**Circuit breaker:** After 5 consecutive Firestore failures, rate limiting is skipped for 30 seconds (fail-open) to prevent cascading latency.

## Audio Proxy (Signed URLs)

`GET /api/v1/audio?url={encodedAudioUrl}` generates time-limited signed URLs for stored audio files. Validates the storage path prefix (`audio/`, `prompts/`, `replies/`) and checks prompt existence for reply audio. Returns a 302 redirect to the signed URL (1-hour expiry). See `specs/signed-url-migration.md` for the full migration plan.
