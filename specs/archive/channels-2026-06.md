---
status: archived
last_validated: 2026-09-28
---

> **Archived 2026-10-28.** The settings surface this designed is no longer the
> tree: the channel strip it shipped was removed from the hub, SIP is planned
> rather than an ingress, and outbound channels were dropped on 2026-07-21.
> Kept for the reasoning behind the descriptor registry and the telephony
> modelling. What is true now is [`specs/channels.md`](../channels.md).


# Channels — inbound & outbound

Status: **Phase 1 shipped (#643)** — the read-model (`GET /api/v1/users/me/channels`),
the `packages/shared/types/channels.ts` descriptor registry, and a **read-only**
`ChannelsOverview` embedded in `SettingsForm` are live. **Phase 2+ not started**
(IA reorganization, control-plane writes, storage consolidation, Bluesky-publishing
connector). Design dated 2026-06-21; updated 2026-06-22 to absorb the surviving AT
Protocol publishing follow-up (see phasing step 3) and to reflect the Phase 1 ship.
Supersedes the ad-hoc "How you reach Vox Pop" + "Connections" grouping in the
settings page. Builds directly on the existing connector
control-plane
(`specs/archive/plan-b-connector-boundaries.md`,
`specs/connector-ingestion-contract.md`).

> **UI simplified 2026-07-21 — model kept, surface pruned (see § Settings IA).**
> The full inbound/outbound spine in this spec remains the documented **target**
> (publishing destinations will grow over time), but the *shipped* settings UI is
> a deliberate subset, for three reasons: **(1)** Bluesky is now the required
> login (PR #642), so it's not a channel you *link* — it's your account; the
> connect/disconnect UI is retired to a read-only identity fact. **(2)** Phone is
> **2FA**, not a primary auth method — it sits under Account & security, not as an
> alternate login. **(3)** Outbound distribution is a per-prompt **share button**
> (URL / oEmbed / Bluesky), not a configured channel, and no non-telephony
> outbound channel needs setup for the foreseeable future — so the Outbound
> channel list is deferred. **Telephony is the only channel with real config, and
> it's inbound prompt-routing** (voicemail prompt + optional IVR). Net shipped IA:
> *Profile / Account & security / Call routing*. Full rationale:
> [[settings-channels-simplification]] memory + `docs/tech-debt.md`.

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
| Phone — responses (call forwarding + SIP) | inbound | `users/{uid}/private_data/call_forwarding` (`CallForwardingConfig`) **+** `users/{uid}/enrichment/sip` (`SipEnrichment`, derived) | `/users/me/call-forwarding`; SIP derived (`sip:handle@domain`) | one `telephony` connector. **SIP is an ingress *address* of this channel, not its own channel** (decided 2026-06-22) |
| Phone voicemail (greeting → callers) | outbound | the IVR plays the user's default prompt + offers any prompt with a **keypad extension** (`apps/telephony` `IvrService`) | telephony webhooks (`webhooks-sip`) | same `telephony` connector — **outbound face**; telephony is **bidirectional** (decided 2026-06-22) |
| Bluesky publishing | outbound | depends on linked identity (`profile.bluesky.{handle,did}`) | `/atproto/publish-prompt` (gated on `bluesky.did`, 409 if unlinked) | no |
| Podcast feed (ingest) | inbound | `rssFeedUrl` on creator/org; parse primitive only | `POST /api/v1/rss/parse` (one-shot preview) | no — parse + URL storage exist; **continuous enrichment ingest not built** |
| Prompts-as-feed (RSS) | outbound | always-on per handle | `apps/public/feeds/[handle]/rss` (built, **unsurfaced**) | no |
| Embed widget (as distribution) | outbound | always-on artifact | n/a | no |
| SMS invites | outbound | telephony egress | telephony (`WEB_BASE_URL` /invite link) | rides telephony |
| (future) Inject prompts into creator's *own* podcast feed | outbound | — | — | **not built** — feed-proxy/merge; see RSS note |
| (future) Bluesky replies/mentions | inbound | — | — | no |

Observation: per-user channel state already lives in **three** different places
(`private_data/call_forwarding`, `enrichment/sip`, `profile.bluesky`) plus the
connector envelope. The channels work is as much *consolidation* as it is UI.

> **Status: parked (2026-06-22)** — no RSS work planned for a while. The
> breakdown below is captured for when it's revisited; nothing here is active
> scope. The channels IA ships without depending on any RSS change.
>
> **RSS is three distinct capabilities, not one (clarified 2026-06-22).** "RSS"
> bundles two product visions plus one already-built primitive; that's why it
> reads as "not on" despite live code. RSS is purely a **channel** (inbound
> enrichment / outbound distribution) — **never the canonical record**; the
> canonical-record direction is AT Protocol/PDS. Both outbound RSS and AT Proto
> posts are the same kind of thing: non-canonical distribution artifacts pointing
> back to the canonical record.
>
> 1. **Inbound — podcast-feed ingest (enrichment).** *Vision; partially built.*
>    `POST /api/v1/rss/parse` previews any feed URL (consolidated the old
>    `/onboarding/import-rss` + `/utils/parse-rss`), and `rssFeedUrl` is stored on
>    the creator/org. The **parse primitive + URL storage exist**; the missing
>    piece is *continuous* ingest of episodes/metadata into a creator enrichment
>    record. Inbound channel.
> 2. **Outbound — prompts-as-a-standalone-feed.** *Built, unsurfaced.*
>    `apps/public/src/app/feeds/[handle]/rss/route.ts` emits a valid RSS 2.0 feed
>    of a creator's live prompts with audio enclosures (`revalidate = 60`), for
>    external ingestion (the code names Surf.Social). Works in prod; just no
>    settings affordance points users at their feed URL. This is the item-
>    generation building block for #3, but is **not** itself either product vision.
> 3. **Outbound — inject prompts into the creator's *own* podcast feed.** *Vision;
>    not built.* You can't push into a feed you don't host, so the only clean
>    mechanism is a **feed-proxy/merge**: Vox Pop hosts `creator's original items
>    + Vox Pop prompt items` (#2 already generates the latter) and the creator
>    re-points/301s their published feed URL at the proxy. Technically straight-
>    forward; the *ask* is heavy (re-pointing your canonical podcast URL risks the
>    subscriber base + triggers Apple/Spotify re-verification), so it's a later
>    play gated on Vox Pop acting as a feed host/proxy. Per-host APIs and
>    Podcasting-2.0 tags offer no universal third-party injection path.
>
> **UX catch shaping #3:** podcasts are one-way — a listener hears the prompt but
> can't respond in-app, so the injected item is awareness/CTA (prompt audio + a
> spoken/linked pointer back to Vox Pop), exactly the non-canonical-artifact
> pattern the AT Proto post follows.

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

#### Registry placement — `packages/shared` (decided 2026-06-22)

The descriptor table lives in **`packages/shared`**, co-located with
`ConnectorTypeSchema`, as a map keyed by `ConnectorType`:

```ts
// packages/shared — paired with ConnectorTypeSchema so the two can't drift
export const CHANNEL_REGISTRY = {
  telephony: { type: 'telephony', direction: 'inbound', label: 'Phone', /* … */ },
  // …one row per ConnectorType
} satisfies Record<ConnectorType, ChannelDescriptor>;
```

Why shared, not core-only:

- **It pairs with its key.** `ConnectorType` already lives in
  `packages/shared/types/records.ts`; the `satisfies Record<ConnectorType, …>`
  makes "every connector type has a descriptor" a **compile-time** guarantee.
  A core-only table would let the enum and its metadata drift apart.
- **Clients import shared packages directly.** The hexagonal boundary routes RSC
  through `serverProxy` → HTTP; apps/web (and apps/public) import only
  `packages/shared` (`@vox-pop/shared`: records, views, codecs). A server-only registry would force
  the clients to duplicate the table or receive every label/icon over the wire
  on each render.
- **It's pure static data, not a service.** No Firebase, no I/O, no ports —
  exactly `@vox-pop/shared`'s remit. Hosted services (`apps/vox-pop-api`) own domain *services*.

The **Bluesky descriptor is the proof case.** `dependsOn: 'bluesky-identity'`
and `gate` are needed on *both* sides: the server enforces them (the existing
409-if-unlinked on `/atproto/publish-prompt`; feature-gate checks) and the
client renders them (the "needs a linked Bluesky identity" prereq line; the
🔒/Upgrade row). A field consumed by both the BFF (`apps/vox-pop-api`) and apps/web has exactly one
non-duplicating home — `packages/shared`. `icon` is the only client-leaning
field, and it's cheap enough to keep co-located.

The `GET /users/me/channels` read-model then composes `ChannelDescriptorSchema`
(static taxonomy) with per-user `ConnectorStatus` (dynamic state) in
`api-codecs.ts`, so the response is codec-validated like every other endpoint.

### Telephony modeling — addresses vs. channels, and direction (decided 2026-06-22)

Two refinements to how the single `telephony` connector surfaces as channels.
Both shipped into the registry + read-model.

- **SIP is an *address*, not a channel.** Call forwarding and the SIP URI are two
  ingress addresses of one inbound **Phone** channel — same connector, same
  destination (the inbox), same health. SIP needs no per-user envelope (the URI
  is derived from the handle), so making it a peer channel would mean a channel
  with no connector behind it. It folds into the Phone row as an address; its
  config stays in the phone "Channel setup" disclosure. (Was a separate `sip`
  `ChannelType`; removed.)
- **Telephony is *bidirectional*** — surfaced as **two rows sharing the connector**,
  the same "appears twice" pattern as Bluesky (identity vs. publishing):
  - **Inbound — "Phone":** voice responses reaching the inbox (forwarding + SIP).
  - **Outbound — "Phone voicemail":** the IVR plays the user's **default prompt**
    as the greeting and offers any prompt the owner has given a **keypad
    extension** (`apps/telephony` `IvrService`). That is the creator's prompt
    distributed by phone — a genuine outbound surface, **not** `comingSoon`. Its
    state mirrors phone reachability; a precise "is the greeting set?" check is a
    Phase-2 refinement.

    **Updated 2026-08-09:** the extensions are no longer positional (the old
    1-2-3 menu over "their live prompts"); each prompt answers to an owner-chosen
    1–6 digit code, `#`-terminated, and a prompt with no code is not offered.
    Config is therefore no longer purely "managed via prompts" — the greeting and
    the codes are edited on the Call-routing settings screen on both clients.
    `configurable: false` on the descriptor is now stale and should flip when
    Phase 2's control-plane writes land.

  Represented as two descriptors (one per direction) rather than one
  `direction: 'bidirectional'` entry, because the read-model buckets by direction
  and the two faces carry different labels, descriptions, and status. **Don't
  reflexively mark channels bidirectional:** web capture also presents-then-captures,
  but its outbound side is just the always-on public page with nothing extra to
  configure, so it stays inbound-only. Phone earns the second row because the
  greeting is *configurable content*.

### Expand the connector allowlist (phased)

`ConnectorTypeSchema` grows from `['telephony']` to cover the real channels. Some
channels are **always-on, zero-config** (web capture) — they appear in the UI as
**status-only rows** (no stored `ConnectorConfigRecord`; the registry marks them
`alwaysOn`). Others get real envelopes. Phasing:

0. **Read-model + read-only overview — ✅ shipped (#643).** `GET /api/v1/users/me/channels`
   projects the scattered sources (`private_data/call_forwarding`,
   `enrichment/sip`, `profile.bluesky`, always-on web/RSS/embed) into one uniform
   inbound/outbound list *without moving any storage*, and a read-only
   `ChannelsOverview` renders it inside `SettingsForm`. This is the projection
   layer; it intentionally does **not** consolidate storage or wire writes.
1. **IA reorganization — ✅ done (this branch).** Restructured `SettingsForm` into
   Profile → Channels overview → **Channel setup** (the Configure-anchor targets:
   call forwarding + SIP) → **Account & identities** (email, push, phone-as-sign-in,
   Bluesky identity link, orgs, account actions), on the *existing* read-model —
   still read-only, no storage migration. The telephony-modeling refinement above
   (SIP folded into Phone; **Phone voicemail** added as the outbound face) landed
   alongside in the registry + read-model.
2. **Eager migration + control-plane writes (decided 2026-06-22).** *Then* move
   the scattered per-user state onto `ConnectorConfigRecord` envelopes under the
   expanded allowlist as a one-time backfill, and point the read-model + the
   enable/disable/Configure writes at the unified store. We chose eager migration
   over keeping the read-model's projection-glue *as the permanent design*: the
   projection is the right Phase-0 shim, but leaving writes pointed at the legacy
   homes indefinitely (and keeping glue that knows every legacy shape) is the debt
   eager migration retires. The telephony consolidation below folds into this pass.
   - **Consolidate telephony (part of this backfill):** fold
     `private_data/call_forwarding` onto the `telephony` connector envelope (the
     duplication debt called out above), migrating the call-forwarding UI from
     `/users/me/call-forwarding` to the generic connector routes.
3. **Promote Bluesky publishing** to an `atproto`/`bluesky` connector type whose
   `enabled` flag governs the publish affordance (today implicit in "is a DID
   linked"). Keeps identity-link and publish-enablement as separate switches.
   This is also where the surviving **AT Protocol follow-up** lands (the 3c–3e
   block in `docs/tech-debt.md`, narrowed 2026-06-22) — it should ship *as* this
   channel, not as standalone settings widgets:

   > ⛔ **DROPPED 2026-07-21 — this entire sub-item is obsolete.** No AT Protocol
   > publishing is planned: *prompt* publishing was dropped (distribution is a
   > per-prompt share button/URL) and *profile* publishing (3c) was dropped because
   > the user already authenticates *with* their AT Protocol identity — pushing our
   > profile back to their PDS is redundant. The only surviving AT-Proto profile
   > idea is the **opposite direction**: an optional one-time profile *import* at
   > sign-up (seed Vox Pop fields from the Bluesky profile; no sync). There is no
   > "Bluesky publishing" outbound channel. The bullets below are kept only as a
   > record of the abandoned plan. See `docs/tech-debt.md` § Recorded decisions +
   > § Deferred Features.

   - **Prompt publishing** (shipped, PR #509/#513) becomes this channel's core
     behavior — the `enabled` flag replaces the implicit "DID linked" gate.
   - **Profile publishing** (3c) is the channel's **Configure** action: publish
     `com.voxpop.actor.profile` via a new `/api/v1/atproto/publish-profile`
     route, or auto-publish on profile save while the channel is enabled. (The
     `rssFeedUrl`-from-primary-org merge is the open `TODO(profile-rssfeed)`.)
   - **Publish status** (replaces the dropped 3d retry queue) is the channel's
     **row status pill**: persist a per-prompt `not-published` / `published`
     (reuse the stored `at://` URI) / `failed` state, surface a failed count on
     the row, and offer click-to-retry that re-calls the inline
     `/api/v1/atproto/publish-prompt`. No background queue — the PDS record is a
     **non-canonical share artifact** (the canonical prompt lives in core-api;
     responses happen on Vox Pop via the URL in the post), so durable retry is
     overkill and manual retry suffices. See `archive/4c-atproto-prompts.md` and
     `docs/tech-debt.md` § AT Protocol follow-up (3c).

### Settings IA — proposed reorganization

> ⚠️ **The full mockup below is the TARGET, not what ships now (2026-07-21).** The
> three simplifications in the top-of-doc callout reshape the near-term UI. Deltas
> against the mockup:
> - **No "Bluesky identity … Disconnect" row.** Bluesky is the login; it renders
>   as a read-only "Signed in as @handle" fact (Account & security). The
>   "show publicly" toggle stays in Profile.
> - **No Outbound channels list yet.** Distribution is a per-prompt share button.
>   `ChannelsOverview`'s outbound section is hidden until a real publishing
>   destination needs config. The "Phone voicemail (outbound)" row folds into the
>   inbound Call-routing config instead of standing as its own outbound row.
> - **Phone appears once, as 2FA** under Account & security — not as an inbound
>   "Phone" channel row *and* a login method.
> - **Inbound collapses to "Call routing"** (telephony): call forwarding + SIP
>   *plus* a **voicemail prompt** section. Decided 2026-07-21: the default is the
>   creator's **latest prompt**, resolved at call time by the telephony service —
>   **no stored binding, no write path** for the default case.
>
>   **Updated 2026-08-09 — both follow-ons have shipped, on web *and* mobile.**
>   Picking a specific prompt (`voicemail-pick-prompt`) and the keypad menu
>   (`ivr`) are no longer `comingSoon`; the Call-routing screen now renders a
>   greeting picker and a per-prompt extension editor over
>   `PUT /api/v1/users/me/voicemail/{default,extension}`. The latest-prompt
>   fallback is unchanged and still needs no binding — it is what an *unpinned*
>   account resolves to.
>
>   The binding did **not** land on `connector_configs/{uid}/items/telephony` as
>   this callout predicted. It lives on `user_app_state/{uid}.voicemail`
>   (default prompt + `digits → postId` map), decided in Stream 4 F7 C so the
>   IVR can fetch the whole menu in one point read and per-owner extension
>   uniqueness falls out of the map key. See
>   `specs/archive/stream4-f7-execution.md` and
>   `apps/vox-pop-api/src/adapters/outbound/firebase/voicemail-routing.ts`.
>
> Near-term shipped IA is therefore **Profile / Account & security / Call
> routing**. Everything below stays as the destination for when outbound
> publishing channels earn real configuration.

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
│        └ call forwarding + SIP address (sip:you@…)        │
│   ○ Bluesky replies    Coming soon                        │
│                                                           │
│  ── OUTBOUND CHANNELS ──  how you distribute prompts      │
│   ● Bluesky publishing Active        [ on  ]  Configure ›  │
│        └ needs a linked Bluesky identity (see Account)    │
│        └ ▲ 2 prompts failed to publish   Retry            │
│   ● Phone voicemail    Active        (plays inbox prompt) │
│   ◐ Prompts feed (RSS) Always on     Get feed URL ›       │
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

Two channels deliberately appear **twice** by design — same backing connector,
split by direction/role:
- **Bluesky:** the *identity link* lives in Account (who you are); the *publishing
  behavior* is the outbound channel row (a thing you do).
- **Phone/telephony:** the inbound **Phone** row (responses reaching your inbox)
  and the outbound **Phone voicemail** row (your prompt played to callers) are two
  faces of the one `telephony` connector.

This resolves the "one chip doing two jobs" problem the current "Connections" /
"How you reach Vox Pop" grouping has. (SIP, by contrast, is *not* a second row —
it's an ingress address folded into the Phone channel; see "Telephony modeling".)

## Gating tie-in

Channel rows are the natural home for tier gates (`docs/feature-gates.md`). Map
cleanly onto rows: Web/RSS = free; Phone dedicated-number / SIP / SMS invites /
Bluesky publishing = `creator_pro` (or the call-forwarding record-tier already in
place). A gated channel renders as a `🔒 / Upgrade ›` row — same control surface,
disabled toggle.

The ship-ungated policy this used to defer to has **run its consolidation pass**
(2026-08-13). New channel rows now add their catalog entry and their gate in the
same change, following the six-step checklist in
[`docs/feature-gates.md`](../docs/feature-gates.md) — including rendering the
shared `FeatureUpsell` rather than inventing a second lock idiom. `🔒 Creator Pro`
in `ChannelsOverview` was the first instance of that idiom and is where the
shared component's visual register came from.

## Open questions

- ~~**Read-model vs. eager migration.**~~ **Resolved: both, sequenced.** The
  read-model shipped as Phase 0 (#643) — a no-migration projection that unblocked
  the IA. Eager migration is **Phase 2**: backfill the scattered state onto
  `ConnectorConfigRecord` and repoint reads + writes at the unified store, retiring
  the projection glue. So eager migration is the *destination*, not a rejection of
  the read-model — see phasing steps 0 and 2.
- ~~**Always-on channels** — do web/RSS get a real disable?~~ **Resolved
  2026-06-22: web capture is presence-only (no channel toggle)** — disabling it
  = disabling the core product. Per-*prompt* control still exists: a prompt can
  be **hidden from the web** (on by default), but that's prompt visibility, not
  a channel switch. (RSS is no longer one "channel": it splits into inbound
  podcast ingest, the built-but-unsurfaced prompts feed, and the unbuilt
  feed-injection vision — see the RSS note under the channel inventory.)
- ~~**Org scoping.**~~ **Resolved 2026-06-22: per-user only for day 1; org-owned
  channels deferred.** The envelope already supports it (`ConnectorConfigRecord.
  ownerId` can be an orgId) and the membership layer exists
  (`organizations/{orgId}/members/{userId}` + the `{ orgId: role }` claim), so
  this is a deliberate scope cut, not a missing primitive. The blocker is
  *publishing as the org*: AT Protocol has no delegated auth, so someone would
  have to log into the org's AT Proto identity and publish from it (or we'd
  operate an org app-password service account — extra surface we don't want day
  1). Revisit when AT Protocol adds delegation. Tracked alongside the org-identity
  question in [`specs/drafts/identity-roadmap.md`](drafts/identity-roadmap.md).
- ~~**Where does the registry live** — `packages/shared` or core-only?~~
  **Resolved 2026-06-22: `packages/shared`** — see "Registry placement" under
  Proposed model. (apps/web can't import `packages/core`; the descriptor pairs
  with `ConnectorTypeSchema`; the Bluesky `dependsOn`/`gate` fields are needed
  server- *and* client-side.)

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
- `specs/archive/4c-atproto-prompts.md` — the AT Protocol publishing posture the Bluesky
  outbound channel surfaces (prompt + profile publishing; non-canonical posture).
- `docs/tech-debt.md` § AT Protocol follow-up (3c) — the narrowed publishing
  backlog this channel is the home for.
