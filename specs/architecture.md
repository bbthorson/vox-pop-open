# Architecture & Data Flow

## Three-Tier Topology

Vox Pop is organized into three architectural tiers — see [`data-separation.md`](data-separation.md) for the full model. This doc covers conventions that apply to whichever HTTP-serving deployable you're touching; the data-separation spec covers *what* lives where.

| Tier | Owns | Open source | Today's deployables |
| :--- | :--- | :--- | :--- |
| **Tier 1 — core-api** | Canonical records (prompts, replies, public profiles), identity primitives, visibility rules | ✅ Open | `apps/core-api/` (Hono on Firebase App Hosting) |
| **Tier 2 — hosted services** | Doors (channel adapters) AND enrichments (derived data over canonical records) | ❌ Commercial | `functions/` (Cloud Functions, async/event-driven); `apps/telephony/` (Twilio phone door, PR-E3/E4); `apps/relationships/` (people-enrichment: CRM notes/tags + identity-merge); future `apps/billing/` for real-time HTTP work |
| **Tier 3 — clients** | UI surfaces that read tier 1 + tier 2 and render views | Mixed | `apps/web/` (dashboard + the web-recording door), `apps/public/` (anonymous public profiles, prompt views, RSS, oEmbed — independent `vox-pop-prompts` backend), `apps/mobile/`, `apps/embed/` (shipped PR #450) |

Phase 4a (apps/web → apps/core-api migration) completed 2026-04-21; see [`decoupling-migration.md`](decoupling-migration.md) for the migration history. apps/web no longer hosts canonical `/api/v1/*` routes that mirror core-api — the surviving routes there are apps/web-only (auth, atproto OAuth, CSP, notifications, webhooks, IVR config, plus a few hybrid orchestration endpoints).

**Implication for writing handlers in any tier:** the API conventions below (error shapes, versioned routes, Zod validation, rate limiting, request-id propagation) apply identically across all HTTP-serving deployables. Patterns established in core-api are the canonical reference; tier-2 services and apps/web mirror them.

## Client Surfaces & AT Protocol Posture

> **Decisions recorded 2026-06-18** (forward-looking — not all implemented yet).
> These set the target client topology and the AT Protocol stance the other
> specs hang off. Companion docs: [`4c-atproto-prompts.md`](4c-atproto-prompts.md)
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
| **Marketing site** | Static | Visitors | n/a | Coopt the existing unused static site + DNS. Keep dead-simple. |
| **Public prompt viewer** | Next.js SSR/SSG (independent `vox-pop-prompts` backend) | Anyone | Most open-sourceable (reference client) | **Split complete** — extracted to `apps/public` (served at `prompts.voxpop…`). Feed + single-entity views. SEO + social unfurls matter — **not** a pure SPA. Projection client now; AppView-capable later. |
| **Dashboard** | CSR SPA | Creators | Closed | Pure bearer-token client of core-api; no SEO. More aligned with "clients are pure HTTP consumers" than today's RSC `serverProxy`. |
| **Embed** | Interactive widget | Third-party sites | Open (mirrored) | Inline prompt + reply capture. Stays interactive — do **not** collapse to a static oEmbed card. |

**Auth is a cross-cutting *surface*, not a fifth product (yet):** a
popup-capable auth origin (`auth.voxpop.…`) starts as a route/subdomain folded
into one of the above and only graduates to its own deployable later (same
trigger logic as Plan D).

### AT Protocol posture — projection + opt-in publish

- **Stance: projection, not a true AppView.** The public viewer reads
  core-api's projection (Firestore canonical), while prompts are *additionally*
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

**apps/core-api** renders no HTML, so it runs its own much stricter API-tier policy (shipped #656) rather than cloning apps/web's: a global `secureHeaders` middleware (`apps/core-api/src/middleware/security-headers.ts`) sets CSP `default-src 'none'` + `frame-ancestors/base-uri/form-action 'none'`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, a locked-down `Permissions-Policy`, and `Cross-Origin-Resource-Policy: cross-origin` (deliberately permissive — core-api is a cross-origin API; CORS gates credentialed reads). Future tier-2 services (`apps/telephony/` etc.) should follow the same API-tier pattern.

## Response Shapes

One unified envelope, discriminated by `success: boolean`. Established across the envelope-Phase-0-through-5 migration (PRs #436–#444) and enforced going forward by `vox-pop/no-success-envelope-extras` (an ESLint rule in `eslint-rules/`) plus the `errorEnvelope(c, ...)` helper that every error site routes through. The canonical reference is [`specs/api-ledger.md`](api-ledger.md) § "Envelope contract"; this section is the short version.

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

Every response from apps/core-api includes an `X-Request-ID` header. Inbound `X-Request-ID` headers are honored (for cross-origin propagation from apps/web's RSC fetches); otherwise a UUID is minted. Apps/web's `withErrorHandler` surfaces the same id in error response bodies. Once the flip lands, this header carries RSC-side correlation across the origin boundary.

Structured logging: Winston in apps/web, pino in apps/core-api. Both emit JSON that Cloud Logging parses natively; `requestId` is a first-class field in both.

## Rate Limiting

Shared Firestore-backed rate limiter, ported to both tiers with the same preset configs:

- **apps/web**: `rateLimit(req, RATE_LIMITS.<preset>)` — wraps the Next.js handler, returns a 429 NextResponse on limit. Since PR-F3b stage 1 this is a thin **shim** that calls core-api's `POST /api/v1/system/rate-limit/check` (system-auth) over HTTP rather than touching Firestore via `firebase-admin` directly; it fails open via a circuit breaker on transport errors. The call signature is unchanged.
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

**Shared Firestore collection** — all rate-limit state lives in core-api's `rate_limits/{ratelimit_<ip>}` (apps/web reaches it via the HTTP shim above; only core-api touches Firestore). Because both tiers' traffic funnels into the same buckets, a burst from one origin temporarily affects the other. The HTTP-call migration is **done** (PR-F3b stage 1); the genuinely-open follow-up is the **per-tier collection split** (separate bucket namespaces so cross-tier traffic doesn't bleed). Tracked in `docs/tech-debt.md`.

## Audio Proxy (Signed URLs)

`GET /api/v1/audio?url={encodedAudioUrl}` generates time-limited signed URLs for stored audio files. Validates the storage path prefix (`audio/`, `prompts/`, `replies/`) and checks prompt existence for reply audio. Returns a 302 redirect to the signed URL (1-hour expiry). Lives in apps/core-api. See [`signed-url-migration.md`](archive/signed-url-migration.md) for the migration history.
