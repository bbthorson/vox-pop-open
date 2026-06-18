# Plan B — Connector boundaries (control plane + connector-config primitive)

> **Status:** recalibrated 2026-06-17 · **Authored in:** `vox-pop-core` (public
> mirror) · **Executes in:** private `vox-pop` repo (core-api control-plane
> primitive + `apps/telephony` migration), except where noted.
>
> Reads on top of `plan-a-core-api-contract.md` — the design rule, the litmus
> test, and the surface audit there are assumed, not repeated.

## Recalibration note (read first)

The plan as originally authored assumed IVR lived as routes **inside** core-api
and needed carving into a new `apps/ivr`. **That carve-out already happened** —
the "PR-E" series shipped it under a different (cleaner) name:

- **#421 (PR-E2)** scaffolded `apps/telephony`.
- **#423 (PR-E3)** moved the IVR + SIP business logic out of `apps/web` into it.
- **#426 (PR-E4)** retired `apps/web`'s telephony proxies; dashboard + mobile now
  call `apps/telephony` directly.

So **B3 (carve IVR out of core-api) is done.** `apps/telephony` *is* the
telephony connector — a tier-2 app that owns Twilio, SIP webhooks, lookup, and
provisioning, and persists canonical state by HTTP-calling core-api.

Two consequences for the rest of this plan:

1. **The original B3 instruction to "remove `call-forwarding.ts` /
   `call-forwarding-lookup.ts` from core-api" is wrong and must NOT be done.**
   Those are not IVR logic — they are the **canonical call-forwarding data CRUD**
   (`/api/v1/users/me/call-forwarding`) and the **system-auth SIP-lookup
   queries** (`/api/v1/call-forwarding/by-phone|by-dedicated|by-uid`) that
   `apps/telephony` reads/writes over HTTP. Deleting them breaks telephony. They
   stay — and Plan B's real work is to **reshape** them into the connector-config
   primitive, not delete them.

2. **B2 is promoted from "spec, don't build" to "build now."** Rationale (from
   the product owner): a uniform connector-config contract is what unlocks
   separating *other* ingress/egress points (public pages, embed, future
   connectors) and lets the web app settings page become a generic control plane.
   Telephony is the ideal **proof-of-concept** because it is **not live yet** —
   migrating its config onto the primitive cannot break production.

## Goal / done-bar

Make the **control plane real and uniform**: the core exposes one contract for
reading/writing any connector's settings, telephony is migrated onto it as the
worked example, and the web settings page can drive any connector's config
through a single shape.

**Done when:**
- A **connector-config primitive** exists in core (centralized settings,
  secrets-by-reference, enable/disable, status) behind a uniform, documented
  contract — a Plan A primitive (instrumented, tagged `Connectors`, in the A5
  surface snapshot).
- **`apps/telephony` reads/writes its call-forwarding config through the
  primitive** instead of the bespoke `call-forwarding*` endpoints (PoC).
- The three API planes are explicit and each route lives on the right one.
- The composition/app-coupled routes have a decided disposition (B4).

## The model (hub + directional connectors)

The core is a **hub**; every human- or machine-facing surface is a
**directional connector app**. There are **three API planes**:

1. **Consumer API** — `/api/v1/*`, documented (Plan A). Apps built on the core.
2. **Ingestion API** — `system/*` behind system-auth. The privileged inbound
   write a connector uses for a non-REST modality. `POST /api/v1/system/replies`
   already *is* this (a captured voicemail becomes a reply). The cross-user
   `call-forwarding/by-*` lookups are on this plane too (SIP webhook → uid).
3. **Control plane** — connector settings. What a management UI (the web app
   settings page) reads/writes to configure a connector. **This is what B2
   builds and standardizes.**

Connector apps own their **data plane** (the modality bridge) and any
connector-specific actions (provision a number, run an OAuth dance).
`apps/telephony` and `apps/embed` are the precedents — connectors already carved
out. The roadmap (product owner): treat the **public pages** and **embed** as
their own apps too, and carve out further ingress/egress points over time. A
uniform control plane is the enabler.

### The control-plane vision (web settings page as orchestrator)

The web app settings page is the **UI orchestration layer** for the control
plane. It should pull the required config schema/values from *any* connector
through the same contract and render/edit them generically — not hard-code a
bespoke form per connector. B2's contract is designed for exactly this:
per-connector config under a uniform envelope, fetched by `connectorType`.

## Decisions (carry forward / confirm)

- **Config is centralized in core** as a primitive — one ownership/permission
  model, one management surface, config is just domain data. *(Confirmed.)*
- **Secrets are NOT centralized** — OAuth/telephony credentials live in a secret
  store; the config record holds a *reference* (`secretRef`), never the raw
  value. *(Confirmed.)* For telephony today the app-level Twilio credentials
  already live in Secret Manager; per-user config holds only identifiers
  (`twilioNumberSid`, `voxpopNumber`), which are references, not secrets.
- **Build the primitive now, not later.** *(Revised.)* The original plan deferred
  this until a 2nd connector forced it. The product owner has chosen to build it
  now because it unlocks the broader connector-separation roadmap, and telephony
  (not live) is a zero-risk PoC. A connector *SDK* / generic framework is still
  out of scope — this is just the config contract.

## The connector-config primitive (B2 design)

### Record shape (`ConnectorConfigRecord`, in `packages/shared`)

```
ConnectorConfigRecord {
  connectorType: string         // 'telephony' | future connectors
  ownerId: string               // scoping: the owning user (org scoping later)
  settings: Record<string, unknown>   // typed-opaque, connector-specific blob
  secretRef?: string            // reference into the secret store; never raw
  enabled: boolean
  status: { state: string, detail?: string, updatedAt }  // connector-reported
  createdAt, updatedAt
}
```

- **`settings` is opaque to core** (validation model below). For telephony it
  carries `{ phoneNumber, lineType, carrier, tier, voxpopNumber, twilioNumberSid }`
  and the verification fields map onto `status`.
- Stored per-owner under `connector_configs/{ownerId}/items/{connectorType}` (or
  reuse the existing `users/{uid}/private_data/*` location during the telephony
  migration — decided in B3').

### Contract (uniform, documented, tag `Connectors`)

- `GET    /api/v1/connectors/{connectorType}/config`  — read the viewer's config.
- `PUT    /api/v1/connectors/{connectorType}/config`  — create/replace.
- `PATCH  /api/v1/connectors/{connectorType}/config`  — partial update.
- `GET    /api/v1/connectors/{connectorType}/status`  — read status.
- `POST   /api/v1/connectors/{connectorType}/enable`  — enable.
- `POST   /api/v1/connectors/{connectorType}/disable` — disable.

User-scoped (the viewer's own config). Cross-user, system-auth lookups (the SIP
`by-phone`/`by-dedicated` reverse index) are an **ingestion-plane** concern and
stay as a telephony-specific query surface — they do not fit the per-viewer
control-plane CRUD and are not part of this primitive.

### Decisions resolved

- **Path namespace:** `/api/v1/connectors/{connectorType}/config` (chosen over
  `/connector-configs`) — reads as "the {type} connector's config," groups
  status/enable under the same prefix, and scales to future connector actions.
- **Validation model — opaque first.** Core enforces the **envelope**
  (connectorType is known, ownership, enabled/status shape) and stores `settings`
  as an opaque blob; the **connector validates its own settings** on read. A
  per-connector schema *registry* (so the web settings page can render
  schema-driven forms) is a deliberate later step, not now.
- **Surface guard:** the new paths are a Plan A primitive → instrumented via
  `OpenAPIHono` + `createRoute`, a new **`Connectors`** entry in `OPENAPI_TAGS`,
  and added to `apps/core-api/openapi.surface.json` (the A5 guard will force this).

## Work items

### B0 — Recalibrate this plan *(done — this rewrite)*
- Reflect that B3 shipped as `apps/telephony`; correct the delete-call-forwarding
  hazard; promote B2 to build-now; capture the control-plane vision.

### B1 — Name the platform *(light)*
- Short note (root README / `CONTRIBUTING`) designating `packages/core`,
  `packages/shared`, `lexicons`, `apps/core-api` as the **platform**, and
  `apps/*` as **connectors/consumers**. Plan A's A6 lint already enforces the
  direction; B1 just writes down what the layers are. No file moves.
- **Accept:** the platform/connector split is written down.

### B2 — Build the connector-config primitive *(the core of recalibrated Plan B)*
- Add `ConnectorConfigRecord` to `packages/shared` + the request codecs.
- Implement the uniform control-plane contract in core-api (routes above),
  instrumented + tagged `Connectors`, added to the surface snapshot.
- Service + port + firebase adapter following the hexagonal structure.
- Opaque-settings validation; ownership-scoped; full envelope tests.
- **Accept:** a client can CRUD a connector's config + read status + enable/disable
  through the documented contract; `gen:openapi` emits the paths; the A5 guard
  is green with the new endpoints in the snapshot.

### B3' — Migrate telephony onto the primitive *(PoC; gated on B2)*
- Point `apps/telephony` at `connectorType: 'telephony'` config instead of the
  bespoke `users/me/call-forwarding` CRUD. The call-forwarding fields move into
  `settings`; verification state into `status`.
- **Decision (B3'):** keep `call_forwarding` storage path or move to
  `connector_configs/*`; keep the `call-forwarding/by-*` system-auth lookups as
  the telephony ingestion query surface (they don't belong in the primitive).
- Safe because telephony is **not live** — no production traffic to break.
- **Accept:** telephony's setup/verify/SIP flows work end-to-end through the
  connector-config primitive; the bespoke user-scoped `call-forwarding` CRUD is
  retired (or thin-shimmed) without breaking the lookup plane.

### B4 — Disposition the composition / app-coupled routes *(riskiest; stage post-launch)*
- Plain `Hono` in core-api today: `people` (CRM), `organizations`, `screening`,
  `notifications`. Decide each:
  - `people`, `notifications` — composition / app-coupled → candidates to move to
    the web BFF (`apps/web`).
  - `screening` — flagged in `records.ts` as canonical user config "owned by
    core-api like call-forwarding," so it may be a **connector/config** candidate
    (a future screening connector), not a BFF move. Decide deliberately.
  - `organizations` — likely a **core domain primitive** (users belong to orgs;
    ownership scoping needs them). Recommend keep in core; decide whether to
    promote to the documented contract.
- **Caution:** moving live endpoints is the highest-risk work. Sequence one at a
  time, behind existing tests; defer anything not launch-blocking.
- **Accept:** each route has a recorded disposition; anything moved is removed
  from core-api with callers updated.

> **Decided dispositions (2026-06-17).** All four were already plain-`Hono`
> (out of the documented contract), so none were polluting it; the question per
> route was promote / move / keep.
> - **organizations** → **promoted to the documented contract** (`Organizations`
>   tag; all 12 endpoints instrumented). *Done — PR #611.*
> - **people** → **move to the web BFF** (the composite) + CRM notes toward
>   `apps/relationships`. *Pending — the remaining B4 work.*
> - **screening** → **keep in core, undocumented.** Not a connector-config fit
>   (it's a *list* of rules, not a single config doc), and committing a
>   pre-beta/paid-gated feature to the public contract is premature.
> - **notifications** → **keep in core, undocumented** (app-coupled FCM push
>   infrastructure; at most a future "push connector" concern).

### B5 — Make the ingestion plane explicit *(docs; low effort)*
- Codify that `system/*` + system-auth (and the `call-forwarding/by-*` lookups)
  is **the inbound connector contract** — a deliberate, connector-author-facing
  surface, not "internal plumbing." A short private note describing how a
  connector authenticates (system-auth) and writes/looks-up.
- **Accept:** the ingestion contract is written down for connector authors.

## Sequencing

```
B0 (done) → B1 (light) → B2 (build primitive) → B3' (telephony PoC)
B4 (stage, post-launch ok) · B5 (anytime)
```
B3' is gated on B2. B2 no longer waits on anything — Plan A landed (#607).

## Out of scope

- The actual **repo split** (Plan D) — `apps/telephony` is a workspace here.
- A **connector SDK / generic framework** — defer until ~3 real connectors.
- A **per-connector settings-schema registry** (schema-driven web forms) — a
  follow-on to B2's opaque-settings baseline.
- The **docs/explanation** of this model (connector topology page) — Plan C.

## Repo notes

- B2 is a **documented primitive**, so it flows to the public Scalar reference
  via the synced `openapi.json` and **must** be added to Plan A's surface
  snapshot when it lands.
- `apps/telephony` is **private-only** (closed-tier) — not mirrored to
  `vox-pop-core`. B3' changes are private-repo only.
