---
status: active
last_validated: 2026-09-03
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
