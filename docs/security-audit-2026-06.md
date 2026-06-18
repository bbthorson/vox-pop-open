# Security Audit — June 2026

Full-application security audit, weighted toward the backend (core-api,
packages/core, functions, tier-2 services) per priority. Five parallel review
passes: core-api authn/authz, input validation & data exposure, Firebase
rules/rate-limiting/storage, tier-2 hosted services, and a light frontend pass.
All findings were verified against the code at the cited file:line; the five
highest-severity items were independently re-verified.

**Note:** `docs/` is not part of the public-mirror sync set, so this report
stays private. Do not move vulnerability details into `apps/core-api/`,
`packages/core/`, or `packages/shared/` paths until fixed.

---

## Executive summary

No unauthenticated full-compromise paths were found. Auth fundamentals are
solid: token/session verification with revocation checks, fail-closed
constant-time system auth, no emulator bypass reachable in production config,
clean secrets hygiene (Secret Manager everywhere, zero hardcoded keys), and
consistent ownership checks on the write paths.

The serious problems are all **read-side data exposure and latent
trust-boundary gaps**:

1. Two public endpoints serialize the full admin-tier `ProfileView` (email,
   settings, lastSeenAt, blockedUsers…) to anonymous callers.
2. An IDOR on `/api/v1/people/list?orgId=` lets any authenticated user
   enumerate any org's repliers **including phone numbers**.
3. The Firestore `users` update rule lets a client self-assign
   `tier: 'creator_pro'` — a paywall bypass the moment feature gates trust it.
4. Telephony webhooks have no Twilio signature verification, and the proxy
   that was supposed to provide it does not exist.
5. The rate limiter's client-IP extraction may be reading a constant load
   balancer IP in production, which would silently neuter per-IP limiting.

The first three are small fixes (a membership check, a projection call, a
rules field-allowlist). Recommended remediation order is at the bottom.

---

## High

### H1 — Public profile endpoints return full `ProfileView` (PII/admin fields)

`apps/core-api/src/adapters/inbound/rest/users-profile.ts:53-61` (public
`GET /users/:handle/profile`) and `resolve.ts:26-33` (public
`GET /resolve/:handle`) return profiles validated against `ProfileViewSchema`,
which is aliased to `ProfileViewAdminSchema`
(`packages/shared/types/views.ts:162`; embedded at `:503`, `:513`) — the widest
shape, carrying `email`, `phoneNumber`, `lastSeenAt`, `settings`,
`blockedUsers`, `followers`, `following`, `reportCount`, `isBanned`. Any of
these present on the Firestore doc (`lastSeenAt` is written on every reply by
`functions/src/triggers/replies.ts:81`; `email`/`settings` via
`PATCH /users/me`) is serialized to anonymous callers. Contrast `users.ts:179`,
which correctly applies `toProfileViewBasic()` for non-self viewers.

**Fix:** project through `toProfileViewBasic()` in `feeds.getUserProfileData`
and `resolveHandle` (or at the route), and narrow `ProfilePayloadSchema.profileUser`
and `HandleResolutionSchema`'s user arm to `ProfileViewBasicSchema`.

### H2 — IDOR: cross-org replier PII via `GET /api/v1/people/list?orgId=`

`apps/core-api/src/adapters/inbound/rest/people.ts:84-93` passes a
caller-supplied `orgId` to `feedService.getPeopleList(uid, orgId)`
(`packages/core/services/feeds.ts:203-213`) with **no org-membership check**.
The service hydrates via `getRepliesForPrompts(promptIds, user)` with no
options, so `includePrivateData` defaults to `true`
(`packages/core/services/replies.ts:123`), and the returned
`EnrichedReplier[]` includes lite-user `phoneNumber` (`feeds.ts:167`). Any
authenticated user can enumerate any organization's repliers (live and
archived prompts) with phone numbers.

**Fix:** before calling the service, mirror the guard in
`organizations.ts:185-192`:
`const role = await organizationService.getMemberRole(orgId, uid); if (!role) → 403`.
Defense-in-depth: thread `includePrivateData: false` for non-owner aggregation.
Audit the sibling `GET /api/v1/people` route for the same gap.

### H3 — Firestore rule lets clients self-escalate `tier` (and write arbitrary fields)

`firestore.rules:24-28`: the `users/{userId}` update rule only blocks
`phoneNumber` and handle changes. `UserRecord` includes
`tier: 'free' | 'creator_pro'` and `status`
(`packages/shared/types/records.ts:104-106`), so any signed-in user can
`setDoc(..., { tier: 'creator_pro' }, { merge: true })` from a browser console.
Latent today (features ship ungated per the feature-gates plan), live paywall
bypass the moment anything trusts `user.tier`. No first-party client writes
`users` via the client SDK — only Admin SDK paths exist.

**Fix:** preferably `allow update: if false` and route all profile updates
through core-api (already the real path). Otherwise field-allowlist with
`request.resource.data.diff(resource.data).affectedKeys().hasOnly([...client-editable set...])`,
pinning `tier`, `status`, `orgMemberships`, `deactivatedAt`.

### H4 — No Twilio webhook signature verification; the verifying proxy doesn't exist

`apps/telephony/src/adapters/inbound/rest/webhooks-sip.ts:36,57,76,97` gate all
four SIP webhooks behind `requireSystemAuth()` only. The file comment claims
apps/web verifies the Twilio signature and proxies through — but no such route
exists, and a repo-wide grep for `validateRequest` / `X-Twilio-Signature`
returns zero matches. Twilio cannot send a `SYSTEM_AUTH_TOKEN` bearer, so when
these webhooks are wired up directly (the documented PR-E4 plan), the only
options are weakening system-auth — leaving the handlers open to forged
`From`/`RecordingUrl`/`Called` fields (fake replies, verification-state
manipulation, outbound SMS triggering).

**Fix:** add Twilio signature middleware
(`twilio.validateRequest(authToken, signature, url, params)` via
`X-Twilio-Signature` + the already-provisioned `TWILIO_AUTH_TOKEN`) on
`/webhooks/sip/*` before pointing Twilio at telephony. Document as a blocking
prerequisite for PR-E4.

### H5 — Rate-limit client IP may be a constant LB IP in production (verify)

`apps/core-api/src/lib/client-ip.ts:13-16` takes the **rightmost**
`X-Forwarded-For` entry. Correct for single-hop Cloud Run ingress; but Firebase
App Hosting fronts Cloud Run with a Google load balancer, where the rightmost
entry is typically Google infrastructure, not the client. If so, all traffic
collapses into one bucket (or `'unknown'`), making per-IP rate limiting and
the `ipHash` abuse signature ineffective platform-wide. The private-IP filter
(`:18-28`) would not catch a public GFE IP.

**Fix:** log the raw `x-forwarded-for` for a few production requests. If a
constant LB IP is rightmost, switch to second-from-right and add a test
pinning the index against a representative production header.

---

## Medium

### M1 — Telephony phone-lookup: unverified bearer, no rate limit, billable per call

`apps/telephony/src/adapters/inbound/rest/phone-lookup.ts:19` calls paid
Twilio Lookup v2 per request, gated only by `requireUserBearer()`
(`apps/telephony/src/middleware/user-bearer.ts:39-51`), which accepts **any
non-empty bearer string** by design and — unlike the call-forwarding routes —
never round-trips to core-api for verification. No telephony route has rate
limiting. Result: anyone with `Bearer x` gets unlimited paid lookups and
carrier/line-type enumeration of arbitrary numbers.

**Fix:** verify the bearer (lightweight core-api verification round-trip)
before spending money, and add Firestore-backed rate limiting to all
telephony routes.

### M2 — Gemini output persisted without schema validation (prompt injection)

`functions/src/aiService.ts:122-156` JSON-parses the model response but never
schema-validates it before `Object.assign` into the reply update
(`functions/src/triggers/replies.ts:411-425`; same pattern at
`prompts.ts:96-102`). A replier can speak injection text steering `sentiment`,
`engagementScore`, `tags`, `summary`; injected `summary` is copied into
`notes` (`replies.ts:423`) and scores poison per-prompt aggregates
(`replies.ts:481-485`). Bounded impact (creator's own dashboard), but
untrusted content trusted as structured data.

**Fix:** Zod-validate the parsed object — clamp `engagementScore` 1–10,
enum-restrict `sentiment`/`energyLevel`, cap `tags` count/length, truncate
`summary` — before assigning. Treat transcript/summary as untrusted text at
render (currently fine: React text nodes).

### M3 — CRM-notes routes interpolate unvalidated `:handle` into a Firestore path

`apps/core-api/src/lib/crm-notes-store.ts:31-37` builds
`users/{viewerUid}/crm/{targetHandle}` from the URL-decoded path param
(`people.ts:130-136`, `:151-172`). A handle like `a%2F..%2F..%2Ffcm` changes
path depth — scoped to the attacker's own subtree (viewerUid is trusted), but
it can clobber sibling docs like `private_data/fcm` or `private_data/screening`.

**Fix:** validate `:handle` against the canonical handle regex
(`/^[a-zA-Z0-9_]{3,20}$/`) at the route boundary.

### M4 — RSS SSRF filter: hostname-literal only

`packages/core/services/rss.ts:37-69` (reachable from public
`POST /api/v1/rss/parse` and org `rssFeedUrl`) regex-blocks loopback and
RFC-1918 on the literal hostname, missing: `169.254.0.0/16` (GCP metadata
`169.254.169.254`), `0.0.0.0/8`, IPv6 private/link-local/ULA, IPv4-mapped
IPv6, numeric encodings (`2130706433`, `0177.0.0.1`), DNS names resolving to
internal IPs (rebinding), and HTTP redirects followed by `rss-parser`.

**Fix:** resolve the hostname and check every resolved address against the
deny ranges before fetching; pin the request to the validated IP; disable or
re-validate redirects.

### M5 — Idempotency keys are global, not per-user

`apps/core-api/src/lib/idempotency.ts:48,74` (used at `prompts.ts:209`) uses
the raw client `Idempotency-Key` as the doc ID. A key collision across users
returns the **first user's cached response** (resource-id leak) or a spurious
409 (write denial). Attacker who learns/guesses a victim's key can pre-register
it.

**Fix:** namespace the doc ID by uid: `doc(\`${uid}_${key}\`)`.

### M6 — Audio proxy: unauthenticated, no status/ownership check

`apps/core-api/src/adapters/inbound/rest/audio.ts:38-88` mints a fresh signed
URL for any `replies/`, `prompts/`, or `audio/` path, checking only that the
parent prompt **exists** (`:62-65`) — not status (archived/deleted), prompt
visibility, or caller authorization. Also fails open if the existence check
throws (`:66-72`, documented). Access control reduces to path unguessability
(`replies/{promptId}/{uid}_{ts}.ext`).

**Fix:** gate the `replies/` branch on prompt `status === 'live'` (+ visibility),
and require auth/ownership for non-live audio. If "URL = capability" is the
accepted model, document it in `specs/archive/signed-url-migration.md`.

### M7 — Stored XSS via `javascript:` URLs in public profile links (frontend)

`apps/web/src/components/public/PublicProfile.tsx:100,112` render
`user.website` / `link.url` directly into `href`. The write-path schema uses
`z.string().url()` (`packages/shared/types/records.ts:93,97`), which accepts
`javascript:alert(1)`; view schemas are bare strings. Click-gated XSS on the
app origin; CSP doesn't contain it (`script-src` includes `'unsafe-inline'`).

**Fix:** scheme-allowlist at the schema
(`.refine(u => /^https?:\/\//i.test(u))`) on `website`, `links[].url`,
`websiteUrl` (`records.ts:416`), and defensively at render.

---

## Low

- **L1 — `SYSTEM_AUTH_TOKEN` has no strength requirement and broad blast radius.**
  `apps/core-api/src/middleware/system-auth.ts:90-99` only checks non-empty. The
  single shared secret authorizes session-cookie minting for arbitrary ID tokens,
  reply creation as arbitrary `authorUid` (`system-replies.ts:56-61`), and
  Bluesky DID→uid binding feeding custom-token minting. Enforce a minimum length
  (≥32 chars) at startup; consider per-service secrets (already in tech-debt).
- **L2 — Any authenticated user can list/enumerate all user docs.**
  `firestore.rules:18` grants `get` + `list` to any signed-in user (names, bios,
  `tier`, `status`, `orgMemberships`). Clients go through core-api; tighten to
  `allow get: if isOwner(userId)`, `allow list: if false` (at minimum kill `list`).
- **L3 — Org creation unvalidated; provisional paid fields client-settable.**
  `firestore.rules:159` allows arbitrary-field org creation including
  `tier: 'enterprise'`, `subscriptionStatus: 'active'`, `domainVerified: true`
  (`records.ts:426,438,442`). Move creation behind core-api or pin billing
  fields at create.
- **L4 — Enhanced-audio signed URLs never expire.**
  `functions/src/services/voiceIsolationService.ts:87-90` mints
  `expires: '2099-12-31'` read URLs stored on the enrichment doc —
  contradicts the signed-URL migration. Store only the storage path and mint
  short-lived URLs via the existing proxy.
- **L5 — Unbounded request strings.** Missing `.max()` on
  `FcmTokenRequestSchema.token` (`packages/shared/api-codecs.ts:43`), org
  `description` (`:57,63`), `usageIntent`/`domain` (`:23,68`). Multi-MB
  persistable strings re-serialized on reads.
- **L6 — Client-asserted content types on storage writes.**
  `storage.rules:44-53` (avatars, world-readable) and `:24,35` (audio) check
  the declared MIME, not magic bytes — minor hosted-content abuse vector,
  size-capped.
- **L7 — `consume-token` endpoint lacks rate limiting**
  (`apps/web/src/app/api/v1/atproto/consume-token/route.ts:17`). Echoes the
  caller's own single-use 120s cookie, so low impact; add `RATE_LIMITS.burst`
  for consistency.
- **L8 — Org custom-claims trigger trusts the doc's `orgId` field**
  (`functions/src/triggers/organizations.ts:31`) rather than the path param.
  Rules currently restrict member writes to org admins; use
  `event.params.orgId` as authoritative for defense-in-depth.

## Info

- Production `ALLOWED_ORIGINS` includes `http://localhost:9002` / `:5173` with
  `credentials: true` (`apps/core-api/apphosting.yaml:66`, `app.ts:91-105`) —
  drop localhost from prod.
- `POST /system/auth/mint-session-cookie` has no rate limit
  (`system-auth-mint.ts:70`) — add one for defense-in-depth.
- CSP `script-src` includes `'unsafe-inline' 'unsafe-eval'`
  (`next.config.mjs:126`) — largely forced by Firebase Auth/GTM; revisit with
  nonces post-beta.
- CSP-report endpoint logs forged reports at `warn` (rate-limited; consider
  `info` + sampling to protect alerting).
- `people.ts:146-149` duplicates `PersonNotesUpdateSchema` inline — import the
  shared schema to avoid drift.
- Telephony verification calls capped at 5 attempts but each is billable;
  acceptable, revisit with M1's rate limiting.

---

## What's done well

- **Token verification** (`session-verifier.ts`): ID token → session cookie
  fallback, revocation checked in production, strict bearer extraction; no
  dev/emulator bypass reachable in prod config.
- **System auth** fails closed on unset secret with constant-time comparison
  (`system-auth.ts:56-99`; mirrored in telephony).
- **Secrets hygiene:** zero hardcoded keys repo-wide; all `apphosting.yaml`
  use Secret Manager references; committed `.env` files are examples or
  emulator fakes.
- **Relationships service isolation is sound:** `viewerUid` always from the
  verified token, doc IDs prefix-bounded — forged `targetUid` only scopes to
  the attacker's own namespace.
- **Write-path authorization is consistent** (replies/prompts/screening/
  call-forwarding/CRM all ownership-checked in the service layer); org auth
  reads the canonical `members` subcollection, not the client-writable map.
- **Rate limiter is transactional** with a well-designed circuit breaker
  (per-bucket contention fails closed; only systemic failure fails open).
- **Firestore reads are Zod-parsed**; error envelope hides internals in prod;
  cursors are tolerantly decoded; limits clamped 1–100.
- **Rules:** prompt/reply client writes fully blocked; enrichments namespace
  hard-denied; rate-limit/idempotency/pending-upload collections default-deny.
- **Frontend:** cookie flags, CSRF origin checks (fail-closed), no open
  redirects, validated postMessage origins, escaped JSON-LD, embed widget has
  no message listener and renders AI content as text nodes.
- **TwiML built via Twilio's escaping builder** — no XML injection.

---

## Recommended remediation order

1. **H1 + H2** — one-line-ish fixes closing live PII exposure (projection +
   membership check). Do these first.
2. **H3 + L2 + L3** — Firestore rules pass: lock `users` updates, kill `list`,
   gate org creation. One rules PR.
3. **M5, M3, M4** — idempotency namespacing, handle validation, SSRF hardening.
   Small, contained core-api changes.
4. **H5** — production XFF verification (an hour of log-reading; potentially
   platform-wide impact).
5. **M2 + M7** — Gemini output Zod schema; URL scheme allowlist.
6. **H4 + M1** — telephony signature verification + bearer verification + rate
   limits, as a blocking prerequisite to wiring Twilio directly (PR-E4).
7. Low/Info items opportunistically or in the pre-beta hardening pass.
