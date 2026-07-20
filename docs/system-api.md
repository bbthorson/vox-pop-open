# System API (`/api/v1/system/*`)

The **system API** is core-api's internal callback surface: endpoints that
trusted sibling services (apps/web, apps/telephony, and future tier-2
deployables) call on behalf of an end user who has no user-auth context at the
call site. It sits **outside** the public, versioned, OpenAPI-documented
`/api/v1/*` contract and carries **no stability guarantee** — both ends ship
from this repo and move together.

> **Naming note.** The archived `specs/archive/decoupling-migration.md` planned
> this as `/api/internal/*`. That path was never built; the surface landed as
> `/api/v1/system/*` instead. The same spec's `POST /api/internal/enrichments/:replyId`
> enrichment write-back was also never built — hosted-tier enrichment still
> writes direct-to-Firestore via `functions/src/services/replyEnrichmentDualWrite.ts`
> (tracked as architecture drift in [#650](https://github.com/bbthorson/vox-pop/issues/650)).

All routes are plain Hono (not the OpenAPI-registered `app.openapi(...)` form),
so they are intentionally absent from `/openapi.json`.

---

## Authentication

Every system endpoint is gated by `requireSystemAuth()`
(`apps/vox-pop-api/src/middleware/system-auth.ts`) — **shared-secret bearer
auth**, distinct from the Firebase user-auth used by the public surface.

```
Authorization: Bearer <SYSTEM_AUTH_TOKEN>
```

- `SYSTEM_AUTH_TOKEN` is sourced from Secret Manager in prod (`apphosting.yaml`)
  and `.env` locally. Every caller in the trust circle shares the same secret.
- Comparison is constant-time (defends against timing side-channels).

| Condition | Status |
| --- | --- |
| Valid token | passes to handler |
| Missing / malformed `Authorization` header | `401` |
| Token mismatch | `401` |
| `SYSTEM_AUTH_TOKEN` env var unset | `503` (fail-closed) |
| `SYSTEM_AUTH_TOKEN` shorter than 32 chars | `503` (fail-closed) |

**End users must never reach these endpoints.** Several expose data or
privileges (mint a session cookie for any ID token, probe arbitrary
rate-limit keys, write identity records) that would be abusable with a user
token.

### Rotating `SYSTEM_AUTH_TOKEN`

Add a new Secret Manager version, then roll **every** consumer. Future hardening
(GCP-issued ID tokens) swaps in at this middleware and would retire this dance.

Learned the hard way during the 2026-07-20 rotation — all three of these caused
real breakage:

> **1. Never pipe `base64` straight into `--data-file=-`.** It emits a trailing
> newline, which gets stored *in the secret*. As of the 2026-07-20 hardening
> `requireSystemAuth` trims `SYSTEM_AUTH_TOKEN` once at the source, so its guards
> **and** the comparison all use the trimmed value — a newline-suffixed secret now
> authenticates correctly rather than silently matching nothing. Strip it at write
> time anyway, so what's stored is exactly the token:
>
> ```sh
> head -c 32 /dev/urandom | base64 | tr -d '\n' \
>   | gcloud secrets versions add SYSTEM_AUTH_TOKEN --project vox-pop-simple --data-file=-
> ```
>
> Verify before rolling anything: `… versions access latest … | xxd -p | tail -c 4`
> must not end in `0a`.

> **2. `:latest` resolves at container-instance startup, not at deploy.** So the
> moment a new version exists, cold-starting instances pick it up while warm ones
> don't — the cutover drifts instead of switching. Force it by updating each
> service (`gcloud run services update --update-secrets` / an App Hosting
> rollout) rather than letting instances cycle on their own.

> **3. The Cloud Scheduler job holds a literal copy**, not a secret reference. It
> must be updated explicitly or the enrichment sweep 401s every pass while
> everything else looks fine. And **pipe gcloud through
> `grep -viE "authorization|bearer"`** — it echoes the created/updated resource
> with headers included, which is how the old token leaked.

There is **no zero-downtime path**: the middleware compares against a single
value, so senders and validator cannot straddle two versions. Expect a window
where AT Proto login and rate-limit checks 401, and do it when traffic is low.

Consumers to roll, in one sitting:

| Consumer | Role | How it picks up a new version |
| --- | --- | --- |
| `vox-pop-api` (Cloud Run) | validates | `gcloud run services update --update-secrets` |
| `apps/web` (App Hosting `vox-pop`) | sends — incl. `atproto/callback` **login path** | App Hosting rollout |
| `reply-enrichment-sweep` (Scheduler) | sends | `jobs update http --update-headers` |
| `apps/telephony` | sends | *not deployed — no action today* |

Disable the superseded version only once every consumer is verified on the new
one.

## Response envelope

System endpoints use the same envelope as the rest of core-api:

```jsonc
{ "success": true,  "data": <payload> }
{ "success": false, "error": { "message": string, "code"?: string }, "requestId": string }
```

`X-Request-ID` from the caller is propagated so log lines correlate across the
service boundary.

---

## Endpoints

All paths are relative to the core-api origin (`CORE_API_BASE_URL`).

### Replies

#### `POST /api/v1/system/replies`
Create a reply on behalf of a resolved user. Used by channel services
(apps/telephony today) that capture a reply from a caller for whom they hold no
Firebase ID token — e.g. a Twilio SIP inbound call resolved to a uid via
`/api/v1/call-forwarding/by-phone`, followed by a recording upload. The channel
service trusts its own ingress and drives the canonical write through core-api.

- **Rate limit:** `write`
- **Body:** `{ authorUid: string, promptId: string, audioUrl: string (url) }`
  — `authorUid` is the resolved uid the reply is attributed to, **not** the
  caller's identity.
- **Response:** the hydrated reply view — identical shape to user-auth
  `POST /api/v1/replies`.

### Connectors (ingestion plane)

Connector-reported status, deliberately excluded from the user-facing
`/api/v1/connectors/*` config write shapes (a user must not be able to fake a
`verified` state). See `specs/connector-ingestion-contract.md`.

#### `GET /api/v1/system/connectors/:connectorType/config?ownerId=<uid>`
Read an owner's connector config. **Rate limit:** `read`.

#### `POST /api/v1/system/connectors/:connectorType/status`
Report status for an owner. **Rate limit:** `write`.
- **Body:** `{ ownerId: string, status: Partial<ConnectorStatus>, enabled?: boolean }`
  — `enabled` lets a connector self-activate on successful verification
  (e.g. telephony's SIP verify callback); omitted leaves it unchanged.

### Rate limiting

#### `POST /api/v1/system/rate-limit/check`
Sibling-service rate-limit check. apps/web's rate-limit shim calls this instead
of touching Firestore directly, so apps/web carries no `firebase-admin`
dependency. Behavior matches the in-process `rateLimit(...)` Hono middleware
exactly (same collection, circuit breaker, fail-open/closed semantics).

- **Body:** `{ key: string, limit: number, windowMs: number }` — caller owns IP
  extraction and private-IP rejection; `key` is a `rate_limits/` doc id
  (no slashes / `.` / `..`).
- **Responses:**
  - `200 { success: true, data: { allowed: true } }`
  - `429 { success: false, error: { message, code: 'RATE_LIMITED' }, requestId }`
    — also returned on per-bucket contention.

### AT Protocol OAuth — state store

#### `GET|PUT|DELETE /api/v1/system/atproto-state/:key`
Backs apps/web's `@atproto/oauth-client-node` **stateStore** adapter, letting
apps/web drop `firebase-admin`. Firestore collection `atproto_oauth_states`,
one doc per in-flight OAuth flow.

- **`GET`** — fetch state; `404` if missing or expired. **TTL enforced on read**
  (~10 min): an expired doc is deleted as a side effect, then `404`.
- **`PUT`** — `{ state: <opaque JSON> }`, stamps `createdAt`. The state shape is
  owned by `@atproto/oauth-client-node` and treated as opaque server-side.
- **`DELETE`** — idempotent (`200` even if the key is missing).

### AT Protocol OAuth — session store

#### `GET|PUT|DELETE /api/v1/system/atproto-session/:key`
Backs apps/web's `@atproto/oauth-client-node` **sessionStore** adapter.
Firestore collection `atproto_oauth_sessions`, doc id = user's AT Proto DID.
**No TTL** — DPoP sessions are long-lived and refreshed on demand; a user
disconnecting their identity `DELETE`s the doc.

- **Encryption boundary:** the payload (DPoP keypairs + refresh tokens) is
  encrypted client-side by apps/web with `SESSION_ENCRYPTION_KEY` (AES-256-GCM)
  before `PUT`. **core-api never sees plaintext and never holds the key.**
- **`PUT`** — `{ ciphertext: string }` (presence + string only; format opaque).

### Auth — session cookie minting

#### `POST /api/v1/system/auth/mint-session-cookie`
Exchange a Firebase ID token for a session cookie value. Called by apps/web's
`ensureSessionCookie` shim; moves the `firebase-admin`
`createSessionCookie(...)` call out of apps/web. The `/auth/session` route
itself stays on apps/web because the cookie must be set on apps/web's own
response (per-origin cookie semantics — see `specs/auth-architecture.md`).

- **Body:** `{ idToken: string, expiresInMs: number }` — `expiresInMs` bounded
  to Firebase's range (5 min – 14 days); apps/web uses 5 days.
- **Responses:**
  - `200 { success: true, data: { sessionCookie: string } }`
  - `400 { success: false, error: { message, code: 'INVALID_ID_TOKEN' }, requestId }`
    — Firebase rejected the token (expired, revoked, malformed, wrong project).

### Users — Bluesky identity

#### `PUT /api/v1/system/users/:uid/bluesky-identity`
Store `{ handle, did }` on a user. Called by apps/web's
`/api/v1/atproto/callback` after the OAuth flow completes server-side, where no
user-auth context exists (the request comes from the PDS, not the browser); the
uid is extracted from the OAuth state token.

- **Body:** `{ handle: string, did: string }` — `did` is `did:plc:…` / `did:web:…`;
  `handle` is the human-readable Bluesky handle. Both length-capped.
- **Responses:**
  - `200 { success: true, data: null }`
  - `404` — the user doc must already exist (caller maps to an
    `account_missing` redirect).

### AT Protocol — sign-in completion

#### `POST /api/v1/system/atproto/signin`
Complete the AT Protocol **login** flow. Called by apps/web's
`/api/v1/atproto/callback` when `state.mode === 'login'`. Finds an existing user
by DID, or creates a new Firebase Auth user + Firestore profile with an
auto-derived handle, then mints a custom token for `signInWithCustomToken`.

- **Body:** `{ did: string, handle: string }`
- **Response:** `{ customToken: string, uid: string, isNewUser: boolean }`

---

### Reply enrichment — reconciliation sweep

#### `POST /api/v1/system/enrichment/sweep`
Re-attempt replies stuck at `aiStatus: 'pending'` (tech-debt #8). Called by
**Cloud Scheduler**, and by an operator draining a backlog by hand.

This is the scoring pipeline's guarantee, not an optimization: the create-seam
trigger observes `pending` almost every time (Antiphony returns the post id long
before transcription finishes), so without this pass essentially nothing is
scored.

- **Body:** optional. `{ limit?: 1–500, concurrency?: 1–20 }`. Cloud Scheduler
  sends **no body**, which is explicitly supported — a 400 there would silently
  stall reconciliation. Unknown keys are rejected (`.strict()`) so a typo'd
  operator flag is loud rather than ignored.
- **Response:** `{ examined, scored, stillPending, unavailable, errors,
  notConfigured, durationMs }`
- **Rate limit:** none, deliberately — rate-limiting the sweep would mean
  silently skipping reconciliation passes. Bounded by batch size + concurrency
  instead; `runReplyEnrichment` is idempotent, so an overlapping pass is
  wasteful, not harmful.
- **Failure:** a thrown pass returns `500` so Scheduler records it and retries.
  Swallowing it would make a broken sweep indistinguishable from an idle one.

---

## Summary

| Method(s) | Path | Rate limit | Caller |
| --- | --- | --- | --- |
| `POST` | `/api/v1/system/replies` | `write` | apps/telephony |
| `GET` | `/api/v1/system/connectors/:connectorType/config` | `read` | connector services |
| `POST` | `/api/v1/system/connectors/:connectorType/status` | `write` | connector services |
| `POST` | `/api/v1/system/rate-limit/check` | — | apps/web |
| `GET·PUT·DELETE` | `/api/v1/system/atproto-state/:key` | — | apps/web |
| `GET·PUT·DELETE` | `/api/v1/system/atproto-session/:key` | — | apps/web |
| `POST` | `/api/v1/system/auth/mint-session-cookie` | — | apps/web |
| `PUT` | `/api/v1/system/users/:uid/bluesky-identity` | — | apps/web |
| `POST` | `/api/v1/system/atproto/signin` | — | apps/web |
| `POST` | `/api/v1/system/enrichment/sweep` | — | Cloud Scheduler |

Handlers live in `apps/vox-pop-api/src/adapters/inbound/rest/system-*.ts` and
`connectors-system.ts` / `rate-limit-check.ts`; they are mounted in
`apps/vox-pop-api/src/app.ts`.

> **This catalogue is incomplete.** `system-voicemail.ts` and
> `system-audio-upload.ts` (both added in Stream 4 F7 C, both consumed by
> apps/telephony) have never been documented here. Noted rather than fixed —
> writing them up properly is its own pass.
