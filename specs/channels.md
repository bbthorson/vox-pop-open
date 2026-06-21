# Channels — inbound & outbound

Status: **design / proposal** (2026-06-21). Not started. Supersedes the ad-hoc
"How you reach Vox Pop" + "Connections" grouping in the settings page once
accepted. Builds directly on the existing connector control-plane
(`specs/archive/plan-b-connector-boundaries.md`,
`specs/connector-ingestion-contract.md`).

## Thesis

The product already *has* channels — ways content comes **in** (replies arrive)
and goes **out** (prompts get distributed). They're just scattered across the
settings page under operational labels, and only one of them (telephony) is
modeled as a first-class connector. This spec proposes promoting **channels** to
the organizing spine of the operational half of settings, sitting on top of the
connector control-plane that already exists.

Two facts make this a refactor, not a greenfield build:

1. **The control-plane primitive already exists and is wired.** `ConnectorConfigRecord`
   (`packages/shared/types/records.ts`) is a uniform per-owner envelope —
   `enabled`, opaque `settings`, `secretRef`, and a generic
   `status.state ∈ {unconfigured, pending, active, error, disabled}` — stored at
   `connector_configs/{ownerId}/items/{connectorType}`, with a full REST contract
   at `/api/v1/connectors/{connectorType}/{config,status,enable,disable}`
   (`apps/core-api/.../rest/connectors.ts`) and a system-auth status-report plane
   (`connectors-system.ts`). The `status.state` enum was *designed* to be rendered
   generically by a control-plane UI. That UI is what this spec is.
2. **Only `telephony` is registered today** (`ConnectorTypeSchema = z.enum(['telephony'])`).
   The other channels (Bluesky, SIP, web capture, RSS) are not connectors yet —
   they live in their own scattered homes (see inventory). Onboarding them onto
   the envelope (or projecting them into a uniform read-model) is the bulk of the
   data work.

## Channel inventory (what exists today, and where)

| Channel | Direction | Current home / storage | Current API | Connector? |
| :--- | :--- | :--- | :--- | :--- |
| Web capture (public page + embed) | inbound | always-on; `apps/public` prompt page + `apps/embed` widget | n/a (no per-user config) | no |
| Phone (call forwarding → voicemail) | inbound | `users/{uid}/private_data/call_forwarding` (`CallForwardingConfig`) | `/users/me/call-forwarding` (dedicated, **not** the connector route) | partial — `telephony` connector exists but the forwarding config predates it |
| SIP address | inbound | `users/{uid}/enrichment/sip` (`SipEnrichment`, derived) | none (derived; UI shows `sip:handle@domain`) | no (telephony-adjacent) |
| Bluesky publishing | outbound | depends on linked identity (`profile.bluesky.{handle,did}`) | `/atproto/publish-prompt` (gated on `bluesky.did`, 409 if unlinked) | no |
| RSS feed | outbound | always-on | `apps/public/feeds/[handle]/rss` | no |
| Embed widget (as distribution) | outbound | always-on artifact | n/a | no |
| SMS invites | outbound | telephony egress | telephony (`WEB_BASE_URL` /invite link) | rides telephony |
| (future) Bluesky replies/mentions | inbound | — | — | no |

Observation: per-user channel state already lives in **three** different places
(`private_data/call_forwarding`, `enrichment/sip`, `profile.bluesky`) plus the
connector envelope. The channels work is as much *consolidation* as it is UI.

## Three layers — keep them distinct

The word "config" is overloaded; the channels UI touches exactly one layer.

| Layer | Example | Who edits | Where |
| :--- | :--- | :--- | :--- |
| **Infra / substrate** | `apphosting.*.yaml`, Twilio creds, `ALLOWED_ORIGINS`, `WEB_BASE_URL` | operators (deploy) | repo yaml / Secret Manager |
| **Per-user channel state** | "my forwarding number", "publishing on/off", verification status | the user, via the channels UI | `connector_configs/...` (+ today's scattered homes) |
| **Identity** | handle, display name, avatar, linked Bluesky DID | the user, via the profile UI | `profile` root |

The channels UI manages **only the middle layer**. Infra merely makes a channel
*available*; identity is a separate concern that some channels *depend on*
(Bluesky publishing requires a linked DID) but is not itself a channel.

## Proposed model

### `direction` is static product metadata, not per-user state

Inbound/outbound is a property of the channel *type*, identical for every user —
so it does **not** belong on `ConnectorConfigRecord`. Put it in a **code-side
channel registry** keyed by `connectorType`:

```ts
// packages/shared (or core) — descriptor table, not stored per user
interface ChannelDescriptor {
  type: ConnectorType;            // matches the connector allowlist
  direction: 'inbound' | 'outbound' | 'bidirectional';
  label: string;                  // "Phone", "Bluesky publishing"
  icon: string;
  alwaysOn?: boolean;             // web/RSS: no stored config, status row only
  dependsOn?: 'bluesky-identity'; // gating dependency, surfaced as a prereq
  gate?: 'tier' | 'flag';         // ties into docs/feature-gates.md
}
```

The envelope stays lean (state); the registry carries presentation + taxonomy.

### Expand the connector allowlist (phased)

`ConnectorTypeSchema` grows from `['telephony']` to cover the real channels. Some
channels are **always-on, zero-config** (web capture, RSS) — they appear in the
UI as **status-only rows** (no stored `ConnectorConfigRecord`; the registry marks
them `alwaysOn`). Others get real envelopes. Suggested phasing:

1. **Read-model first (no migration):** a `GET /users/me/channels` aggregate that
   projects the scattered sources (`call_forwarding`, `enrichment/sip`,
   `profile.bluesky`, always-on web/RSS) into one uniform list shaped like the
   channel registry + connector status. The UI consumes only this. Zero data
   migration; unblocks the IA immediately.
2. **Consolidate telephony:** fold `private_data/call_forwarding` onto the
   `telephony` connector envelope (it's the duplication debt called out above),
   migrating the call-forwarding UI from `/users/me/call-forwarding` to the
   generic connector routes.
3. **Promote Bluesky publishing** to an `atproto`/`bluesky` connector type whose
   `enabled` flag governs the publish affordance (today implicit in "is a DID
   linked"). Keeps identity-link and publish-enablement as separate switches.

### Settings IA — proposed reorganization

The profile half is untouched. The operational half (today's "How you reach Vox
Pop" + "Connections") becomes Inbound / Outbound channel lists, each row a
uniform `{ label · status pill · enable toggle · Configure }`. Account plumbing
(email, push, identity links, orgs, logout/delete) collects in its own section.

```
┌─ Settings ───────────────────────────────────────────────┐
│                                                           │
│  PROFILE  (unchanged — "How others see you")              │
│   avatar · display name · handle · bio · links · …        │
│                                                           │
│  ── INBOUND CHANNELS ──  how responses reach your inbox   │
│   ◐ Web capture        Active        (always on)   ›      │
│   ● Phone              Verified      [ on  ]  Configure ›  │
│   ○ SIP address        Off           [ off ]  Configure ›  │
│   ○ Bluesky replies    Coming soon                        │
│                                                           │
│  ── OUTBOUND CHANNELS ──  how you distribute prompts      │
│   ● Bluesky publishing Active        [ on  ]  Configure ›  │
│        └ needs a linked Bluesky identity (see Account)    │
│   ◐ RSS feed           Active        (always on)   ›      │
│   ◐ Embed widget       Active        Get embed code ›     │
│   ○ SMS invites 🔒      Creator Pro   Upgrade ›            │
│                                                           │
│  ── ACCOUNT & IDENTITIES ──                               │
│   email · push notifications                              │
│   Bluesky identity   @name.bsky.social   Disconnect       │
│   Organizations …                                         │
│   Log out · Delete account                                │
└───────────────────────────────────────────────────────────┘

status pill ↔ ConnectorStatus.state:
  ● active   ◐ active/always-on   ○ unconfigured/disabled   ▲ error   🔒 gated
```

Bluesky deliberately appears **twice** by design: the *identity link* lives in
Account (it's who you are); the *publishing behavior* is the outbound channel row
(it's a thing you do). This resolves the "one chip doing two jobs" problem the
current "Connections" group has.

## Gating tie-in

Channel rows are the natural home for tier gates (`docs/feature-gates.md`). Map
cleanly onto rows: Web/RSS = free; Phone dedicated-number / SIP / SMS invites /
Bluesky publishing = `creator_pro` (or the call-forwarding record-tier already in
place). A gated channel renders as a `🔒 / Upgrade ›` row — same control surface,
disabled toggle. Add the rows to the feature-gates registry when this ships
ungated, per the standing policy.

## Open questions

- **Read-model vs. eager migration.** Phase 1 read-model is lowest-risk and
  unblocks the IA; do we ship the IA on the projection and migrate storage lazily,
  or migrate first? (Recommendation: read-model first.)
- **Always-on channels** — do web/RSS get a real disable, or are they presence-only
  status rows? (Disabling web capture = disabling the core product; probably
  status-only, no toggle.)
- **Org scoping.** `ConnectorConfigRecord.ownerId` already anticipates org-owned
  connectors. Are channels per-user, per-org, or both? (Envelope supports both;
  UI/IA needs a decision.)
- **Where does the registry live** — `packages/shared` (so apps/web + apps/public
  + connectors agree) or core-only?

## Non-goals

- Editing infra (`apphosting.*.yaml`) from the UI — that's the substrate layer.
- Net-new channel *capabilities* — this is IA + control-plane consolidation over
  channels that already exist. New channels (Bluesky replies, etc.) are tracked
  but out of scope for the first cut.
- Touching the public **profile** half of settings.

## Related

- `specs/archive/plan-b-connector-boundaries.md` — the connector primitive.
- `specs/connector-ingestion-contract.md` — connector status-report plane.
- `specs/data-separation.md` — record/enrichment/private_data tiering the channel
  state lives in.
- `docs/feature-gates.md` — the gating registry channel rows feed into.
- `specs/plan-d-repo-split.md` — platform-vs-connectors decoupling this rides on.
