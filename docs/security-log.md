---
status: active
last_validated: 2026-09-05
---

# Security Incident Log

Chronological record of security vulnerabilities discovered and fixed in Vox Pop. Each entry captures the vulnerability, what we learned, and the preventive measure applied.

Read this before adding new write endpoints, new public reads, new third-party integrations, or new auth surfaces — there's usually a relevant prior incident.

> Previously lived at `.jules/sentinel.md` (Jules AI assistant config). Moved to `docs/` so the institutional knowledge is tool-agnostic.

---

## 2024-12-18 - Missing Rate Limiting on Write Operations
**Vulnerability:** The `POST /api/prompts` endpoint was missing rate limiting, allowing potential abuse via rapid prompt creation.
**Learning:** While `onboard` had rate limiting, other write endpoints like `prompts` were missed. This highlights the importance of auditing all write endpoints, not just the initial entry point.
**Prevention:** Ensure all write operations (POST, PUT, DELETE) in API routes have explicit rate limiting. Use a shared middleware or helper function like `rateLimit`.

## 2025-12-27 - Rate Limiting on Sensitive Batch Operations
**Vulnerability:** The `POST /api/users/claim-replies` endpoint performs expensive batch updates on Firestore. Without rate limiting, an authenticated user could spam this endpoint to exhaust quotas or degrade database performance.
**Learning:** Even authenticated endpoints need rate limiting, especially those that trigger batch writes or large queries.
**Prevention:** Implemented strict per-user rate limiting (5 req/hour) on `claim-replies` using the shared `rateLimit` utility.

## 2025-01-02 - SSRF in RSS Parsers
**Vulnerability:** API endpoints (`parse-rss`, `generate-questions`) were instantiating `rss-parser` directly without URL validation, allowing potential SSRF attacks against localhost or private IP ranges.
**Learning:** Third-party libraries often don't include security defaults like blocking private IPs. Centralizing logic in a Service (like `RssService`) allows for enforcing security policies in one place.
**Prevention:** Refactored endpoints to use the shared `RssService` which implements a `validateUrl` check, blocking non-HTTP protocols and private network addresses.

## 2025-01-08 - CSRF on Form-Based API Endpoints
**Vulnerability:** The `POST /api/prompts` endpoint accepted `multipart/form-data` and relied on a `Lax` session cookie for authentication. This combination allowed attackers to trigger prompt creation via cross-site HTML form submissions (CSRF), as `Lax` cookies are sent on top-level navigations.
**Learning:** Standard cookie-based authentication (even with `SameSite=Lax`) is insufficient for endpoints that accept simple HTML form submissions (`multipart/form-data`, `application/x-www-form-urlencoded`).
**Prevention:** Implemented `verifyOrigin` helper to strictly check `Origin` or `Referer` headers for state-changing requests, ensuring they match the server's origin. Requests using Bearer tokens are exempt as they are immune to browser-based CSRF.

## 2025-01-15 - Rate Limiting on Public Read Endpoints
**Vulnerability:** The `GET /api/replies` endpoint was unrestricted, allowing unauthenticated users to scrape content or potentially exhaust database quotas via rapid requests.
**Learning:** Read-only endpoints (`GET`) are often overlooked in security audits but can be vectors for Denial of Service (DoS) or resource exhaustion, especially when publicly accessible.
**Prevention:** Implemented IP-based rate limiting (60 requests/minute) for `GET /api/replies` using the `rateLimit` utility to balance public access with abuse prevention.

## 2025-01-26 - Unbounded Input Lengths in API Schemas
**Vulnerability:** The `UpdateAuthorDataRequestSchema` and `SubmitReplyRequestSchema` allowed strings and arrays of arbitrary length, exposing the application to Denial of Service (DoS) attacks via massive payloads.
**Learning:** Zod schemas are used for validation but default to allowing any length string/array unless explicitly constrained. Missing `.max()` is a common oversight.
**Prevention:** Audited and updated `shared/api-codecs.ts` to enforce explicit `.max()` limits on `authorNotes`, `authorTags`, `phoneNumber`, and `otp`.

## 2026-09-05 - Responder Sessions Accepted as Creator Sessions on Every BFF Route
**Vulnerability:** `packages/shared/auth-tokens.ts` states that a `responder` (phone-OTP) session "can never reach a creator's inbox", but only apps/web's RSC verifier enforced it. The BFF verified against `ALL_SESSION_AUDIENCES` and no route or middleware read `session.audience`, so a responder token was accepted on the reply feed, search, download, profile edits, organisations, connectors and people. Because `POST /auth/otp/verify` mints the session for whatever uid owns the number, a creator who linked their phone could be fully impersonated by whoever received SMS for it — SIM swap, a recycled number, a shared handset — for the token's 12 hours, with no refresh family to revoke and nothing checked server-side on the hot path.
**Learning:** A privilege contract that lives only in a doc comment is not enforced, and no test could fail. Worse, the suite actively concealed it: route tests mocked `verifyToken` to resolve `{ uid } as Awaited<...>` — a cast that produced a session object with no `audience` field at all, which every gate would have had to treat as some tier. The `as` cast is what let a lie about the credential type compile.
**Prevention:** `requireAuth()` now defaults to `audiences: ['creator']` and 403s anything else; the three routes a responder genuinely needs (`POST /replies`, `POST /audio/upload`, `GET /users/me`) opt in explicitly and say why at the call site. **The default, not an allowlist** — enumerating creator routes would leave every route added afterwards open until someone remembered. `optionalAuth()` got the same treatment, resolving a non-permitted tier to anonymous rather than to a viewer, because those routes hand an owner the owner-tier view of their own content. The 403 is derived into the OpenAPI document by `createAppRoute`, and `middleware/auth-audience.test.ts` asserts the default rather than any one route.

## 2026-09-05 - Public Organization Routes Returned the Whole Record
**Vulnerability:** `GET /organizations/slug/{slug}`, `GET /organizations/slug/{slug}/profile` and the org branch of `GET /resolve/{handle}` are anonymous, and `OrganizationView.record` is the entire `OrganizationRecord`. Anyone who could guess a slug read `domainVerificationToken` (the secret proving control of the org's DNS zone, which gates auto-join), `billingEmail`, `stripeCustomerId`, `subscriptionStatus`, `ownerId` and `domain`. Migration 0004 asserts the token is "never projected into a view" — but the view *was* the record. In `HandleResolutionSchema` the raw org sat one line below a comment promising the public boundary strips PII.
**Learning:** "View" in the name does not make something a projection. Where a View wraps a Record wholesale, every field added to that Record is published by whatever public route returns it — the leak arrives later than the code that caused it. The route tests missed it because the fixture was minimal: a fixture with no `billingEmail` cannot demonstrate that `billingEmail` is returned, so the negative assertions need a maximal fixture.
**Prevention:** `OrganizationViewPublicSchema` + `toOrganizationViewPublic()` in `packages/shared/types/views.ts`, following the existing `toPromptViewPublic` idiom (schema `omit` mirrored by a projection function, so the two cannot drift). Applied on all three anonymous routes, and for every caller rather than behind a viewer branch — a branch would leave the sensitive shape one `if` away from the anonymous path. Members read the full record through the membership-gated `GET /{orgId}`. Registered as a distinct OpenAPI component so `/docs` shows the boundary.
