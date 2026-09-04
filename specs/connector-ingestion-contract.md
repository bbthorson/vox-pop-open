---
status: active
last_validated: 2026-09-03
---

# Connector ingestion contract (system-auth plane)

> **Audience:** authors of a **connector** app (`apps/telephony`, future ingress
> connectors). **Status:** descriptive — documents the existing `system/*` +
> system-auth surface as a deliberate, connector-author-facing contract (Plan B,
> B5). Private note; not part of the public OpenAPI.

A connector bridges a non-REST modality (a phone call, an inbound webhook) into
the core. To do that it uses the **ingestion plane**: a privileged,
service-to-service surface distinct from the consumer API (`/api/v1/*`,
user-auth) and the control plane (`/api/v1/connectors/*`, user-auth). This is not
"internal plumbing to hide" — it is the contract a connector writes against.

## Authentication — system-auth

Ingestion endpoints require **system-auth**, not a user bearer. The connector
presents the shared service token:

```
Authorization: Bearer <SYSTEM_AUTH_TOKEN>
```

Enforced by the `requireSystemAuth` middleware in core-api. The token is a
deployment secret shared between the platform and the connector (Secret Manager
in prod). A connector has no end-user bearer at ingestion time — an inbound SIP
webhook isn't authenticated as the caller — so it acts as a trusted service and
supplies the uid/identifiers itself (resolved via the lookup endpoints below).

> System-auth is all-or-nothing trust. Keep the token out of client surfaces;
> only server-side connector code ever holds it.

## The ingestion endpoints

### Write: capture a reply

```
POST /api/v1/system/replies        (system-auth)
```
The canonical inbound write. A connector turns a captured modality artifact
(e.g. a voicemail recording + transcription) into a `ReplyRecord`. This is how
`apps/telephony` lands a voicemail as a reply on the right prompt.

### Lookup: resolve a routing target → uid

The SIP reverse index — a connector receiving an inbound call only knows phone
numbers, and must map them to the VoxPop user before writing:

```
GET   /api/v1/call-forwarding/by-phone?phoneNumber=...      (system-auth)
GET   /api/v1/call-forwarding/by-dedicated?voxpopNumber=... (system-auth)
GET   /api/v1/call-forwarding/by-uid/:uid                   (system-auth)
PATCH /api/v1/call-forwarding/by-uid/:uid                   (system-auth)
```
- `by-phone` — free-tier: match an inbound caller's number to a verified+enabled
  forwarding config.
- `by-dedicated` — paid-tier: map a dedicated VoxPop number back to its owner.
- `by-uid` GET/PATCH — read / update verification state for a known uid (the
  connector PATCHes verification transitions after running its own flow).

These are **cross-user** reads (they expose data across owners), which is exactly
why they sit behind system-auth rather than user-auth, and why they are **not**
part of the user-scoped connector-config control plane (Plan B). They are a
telephony-specific ingestion query surface.

## How the planes relate

| Plane | Path | Auth | Who calls it |
|---|---|---|---|
| Consumer API | `/api/v1/*` (Plan A surface) | user bearer | apps built on the core |
| Control plane | `/api/v1/connectors/{type}/config` | user bearer | the web settings UI (per-owner config) |
| Ingestion | `/api/v1/system/*`, `/api/v1/call-forwarding/by-*` | system-auth | connector apps (service-to-service) |

A connector typically uses **all three indirectly**: the user configures it via
the control plane; the connector reads that config + the lookup index on the
ingestion plane; and it writes captured artifacts back via `system/replies`.

See `specs/plan-b-connector-boundaries.md` for the connector model and the
connector-config primitive.
