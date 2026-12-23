---
status: active
last_validated: 2026-12-23
---

# Connector ingestion contract (system-auth plane)

> **Audience:** authors of a **connector** app (`apps/telephony`, future ingress
> connectors). **Status:** descriptive — documents the existing `system/*` +
> system-auth surface as a deliberate, connector-author-facing contract (Plan B,
> B5). Not part of the public OpenAPI, and no stability promise.

A connector bridges a non-REST modality (a phone call, an inbound webhook) into
the core. To do that it uses the **ingestion plane**: a privileged,
service-to-service surface distinct from the consumer API (`/api/v1/*`,
user-auth) and the control plane (`/api/v1/connectors/*`, user-auth). This is not
"internal plumbing to hide" — it is the contract a connector writes against.

## Authentication — system-auth

Ingestion endpoints require **system-auth**, not a user bearer. The connector
presents its own service secret:

```
Authorization: Bearer <SYSTEM_AUTH_TOKEN_TELEPHONY>
```

Enforced by the `requireSystemAuth({ callers })` middleware in the BFF
(`apps/vox-pop-api/src/middleware/system-auth.ts`). The secret identifies
**which** deployable is calling (`SYSTEM_CALLERS`: `web`, `public`,
`telephony`, `ops`), and every route names the callers it accepts — the
ingestion routes below accept `telephony` only, presenting
`SYSTEM_AUTH_TOKEN_TELEPHONY`; see `docs/system-api.md` § Per-caller secrets. The secrets are deployment secrets
(`wrangler secret put` on Workers). A connector has no end-user bearer at ingestion time — an inbound SIP
webhook isn't authenticated as the caller — so it acts as a trusted service and
supplies the uid/identifiers itself (resolved via the lookup endpoints below).

> System-auth is service-level trust, narrowed per caller by the route
> allowlist. Keep the secret out of client surfaces; only server-side connector
> code ever holds it.

## The ingestion endpoints

Per-endpoint request and response shapes live in `docs/system-api.md`; this
section is the map.

### Write: capture a reply

```
POST /api/v1/system/replies        (system-auth)
```
The canonical inbound write. A connector turns a captured modality artifact
(e.g. a voicemail recording + transcription) into a `ReplyRecord`. This is how
`apps/telephony` lands a voicemail as a reply on the right prompt.

Around it, a connector without a user bearer also uses:

```
POST /api/v1/system/audio/upload              (system-auth)
GET  /api/v1/system/voicemail/routing?uid=... (system-auth)
GET  /api/v1/system/users/:uid                (system-auth)
POST /api/v1/system/users/by-phone            (system-auth)
```
- `audio/upload` — upload the captured audio before writing the reply.
- `voicemail/routing` — which of the owner's prompts a caller can reach
  (configured default, else the newest prompt).
- `users/:uid` and `users/by-phone` — read an owner, and find-or-create the
  identity behind a caller's phone number so their replies share one author.

### Caller verification and rate limiting

```
POST /api/v1/system/caller-verification/start     (system-auth)
POST /api/v1/system/caller-verification/sms-reply (system-auth)
POST /api/v1/system/rate-limit/check              (system-auth)
```
- `caller-verification/start` — after a call, begin confirming that the caller
  owns the number they called from.
- `caller-verification/sms-reply` — hand over an inbound text: STOP and START
  words set the number's SMS opt-out, and a confirming word completes the
  verification.
- `rate-limit/check` — spend against the shared Postgres limiter. A Worker has
  no memory between isolates, so a connector must not count locally. `web` and
  `public` may call this one too.

### Lookup: resolve a routing target → uid

The SIP reverse index — a connector receiving an inbound call only knows phone
numbers, and must map them to the VoxPop user before writing:

```
GET /api/v1/call-forwarding/by-phone?phoneNumber=...      (system-auth)
GET /api/v1/call-forwarding/by-dedicated?voxpopNumber=... (system-auth)
```
- `by-phone` — the shared number: match the number a call was forwarded from to
  the owner with a verified, enabled forwarding config.
- `by-dedicated` — map a dedicated VoxPop number (`numberKind: 'dedicated'`) back
  to its owner. It needs verification but not `enabled`, on purpose: the number
  still rings while forwarding is switched off.

Both read the `connector_configs` table, and both skip an owner whose account is
deactivated.
The former `by-uid` GET/PATCH are retired; reading config and reporting
verification moved to the connector endpoints below.

### Connector config, routing and status

```
GET  /api/v1/system/connectors/{type}/config?ownerId=... (system-auth)
PUT  /api/v1/system/connectors/{type}/routing            (system-auth)
POST /api/v1/system/connectors/{type}/status             (system-auth)
```
- `config` — read an owner's connector config.
- `routing` — write the connector-owned routing settings (`phoneNumber`,
  `voxpopNumber`, `numberKind`, `twilioNumberSid`: `SYSTEM_OWNED_SETTINGS` in
  `@vox-pop/hosted`). The user-facing control plane 403s on those keys, so a user can't route someone else's number to themself.
- `status` — report connector status (e.g. verification) for an owner, and
  optionally enable the connector. Users can't write `status`.

These are **cross-user** reads (they expose data across owners), which is exactly
why they sit behind system-auth rather than user-auth, and why they are **not**
part of the user-scoped connector-config control plane (Plan B). They are a
telephony-specific ingestion query surface.

## How the planes relate

| Plane | Path | Auth | Who calls it |
|---|---|---|---|
| Consumer API | `/api/v1/*` (Plan A surface) | user bearer | apps built on the core |
| Control plane | `/api/v1/connectors/{type}/config` | user bearer | the web settings UI (per-owner config) |
| Ingestion | `/api/v1/system/*`, `/api/v1/call-forwarding/by-*` | system-auth (per caller) | connector apps (service-to-service) |

A connector typically uses **all three indirectly**: the user configures it via
the control plane; the connector reads that config + the lookup index on the
ingestion plane, and reports status and routing there; and it writes captured
artifacts back via `system/replies`.

See `specs/archive/plan-b-connector-boundaries.md` for the connector model and
the connector-config primitive (archived; the code is now authoritative).
