---
status: design
last_validated: 2026-08-09
---

# Spec: Mobile App — the "phone + contacts replacement"

> **Status (2026-06):** Unified spec. This is the **single source of truth** for the mobile app —
> product strategy, capture phases, architecture, data model, screening, contact sync, and the
> callback escape hatch. It supersedes and absorbs the former `specs/consumer-call-app.md` (now a
> redirect stub). The scheduled-callback subsystem keeps its deep design in
> [`callback-scheduling.md`](./callback-scheduling.md) (summarized in § 8). The relationships-service
> CRM/discovery work is detailed in [`people-enrichment-split.md`](../archive/people-enrichment-split.md).
>
> **This round produced docs + plan only — no code.** The build is phased in § 10.
>
> **Status (2026-07-19):** Revalidated against the post-Stream-4 architecture. `apps/core-api` +
> `packages/core` were **deleted** (Stream 4 E2); everything the mobile app talks to is now the
> **BFF** (`apps/vox-pop-api`), which fronts the **Antiphony platform** (`api.antiphony.dev`) for
> canonical posts/replies/audio. The prior Expo app was **removed 2026-06**, so "greenfield" is now
> literal — `apps/mobile/` is an empty slot. Biggest substantive change since 2026-06: the
> **server-side call pipeline this spec depended on is shipped and in production** (§ 2.0) — an
> incoming call is greeted by the owner's own live prompt and the voicemail lands as an Antiphony
> reply post. What remains is the device side. Also added: the Truecaller positioning (§ 1) and the
> free-tier **one-live-prompt** limit (§ 2.0, feature-gates).

---

## 1. Vision & positioning — two products, one backend

The phone call is the most disruptive notification we tolerate. People silence and aggressively
screen calls, yet keep "anyone can call anytime" alive **only** because, occasionally, a call
genuinely needs to get through. The mobile product's goal is to **replace the phone *and* contacts
apps**: turn most calls into async voice messages (voice messaging is beloved and exploding
globally), give a **trustworthy escape hatch** so people believe an urgent call can still happen
*without inconveniencing the receiver*, and wrap it in a **contacts experience that grooms itself**
instead of rotting into a junk drawer.

Vox Pop pivoted to podcast producers for a tangible B2B audio-capture use case. That remains the
right call for the **web** product. The **mobile** app is where the original consumer dream lives.

| | Surface | Audience | Primary job |
|---|---|---|---|
| **Web** (`apps/web`) | Dashboard + public pages | Businesses, podcasters, creators | Capture & manage audience audio |
| **Mobile** (`apps/mobile`) | **Android-first** app | Individuals / consumers | Replace the disruptive phone call with async voice **and** replace the contacts app with a self-grooming CRM |

These are **two products on shared infrastructure**, not a backend fork. Mobile reuses the existing
telephony door, reply pipeline, inbox, and account model. The mobile product is intended to ship
under its **own brand name** (TBD — § 9); the brand is a presentation/config layer, not a code
reorganization.

> **Superseded 2026-08-01 — read the § 12 entry before relying on the paragraph above.** Mobile is
> now the **consumer client of the same product**, under the **same brand**: TweetDeck (web) vs
> Twitter (mobile). The audience split in the table still holds, but "two products" and "own brand
> name" no longer do, and feature overlap between the surfaces is expected rather than drift.

**Android-first.** We target Android because it provides the necessary APIs for call
handling — `CallScreeningService` / `RoleManager` (default-dialer/contacts role) make a genuine
phone-replacement and native call interception possible.

**The closest existing analogue is Truecaller** — an app whose whole identity is holding the
phone's caller-ID/screening roles to identify and intercept incoming calls. Our version goes one
step further than identify-and-block: an intercepted call is **routed into the Vox Pop pipeline**
(telephony → BFF → Antiphony), where the **owner's own live prompt — an Antiphony audio post —
plays as the greeting**, and the caller's message lands in the owner's inbox as a reply post on
that prompt. Truecaller kills the interruption; we kill the interruption *and capture the intent*.
The routing/greeting/capture half of that sentence is **already in production** (§ 2.0) — the
Truecaller half (native interception) is the device-side build.

---

## 2. Capture model — phased

"Capture every call" is the thesis, but it's a device/carrier/OS problem, not a backend one. We
stage it so Phase 1 ships on infrastructure that already works.

### Phase 0 — the server-side pipeline (SHIPPED, in production)

The entire call-to-inbox path this spec depends on exists today, end to end
(`apps/telephony/src/lib/ivr-service.ts`, Stream 4 F7 C):

1. **Resolve the callee.** An incoming call reaches `apps/telephony` addressed by SIP handle,
   dedicated number (paid), or carrier `ForwardedFrom` (free).
2. **Ask the BFF what a caller can reach.** `GET /api/v1/system/voicemail/routing` returns the
   owner's default prompt + a keypad extension map over their other prompts. Prompts are
   **Antiphony posts** (addressed by post id); which prompt an un-targeted call lands on is the
   owner's configured choice via `PUT /api/v1/users/me/voicemail/{default,extension}`.
3. **The owner's prompt IS the greeting.** The default prompt's own audio (an Antiphony signed URL)
   plays to the caller; a prompt the owner has assigned a **keypad extension** is additionally
   offered ("For {title}, dial extension {digits}"), and a prompt with no code is not offered.
4. **The voicemail becomes a reply post.** The recording is pulled from Twilio, uploaded through
   the BFF to Antiphony (content-addressed blob), and written as a reply post on the prompt —
   idempotent on `RecordingSid`. The caller's number resolves to the *same* uid Firebase phone-auth
   would mint on the web, so a voicemail and a later on-domain reply are one identity.

> **Config UI shipped 2026-08-09 (both clients) — steps 2 and 3.** Those `PUT` routes had no caller
> for months; the API was the whole contract. So routing had exactly one reachable state (the
> newest-prompt fallback) and the extension map was permanently **empty**, which means the keypad
> menu — fully implemented in `ivr-service.ts` this whole time — was never actually spoken to a
> caller in production. `/settings/calls` on **apps/web and apps/mobile** now renders a greeting
> picker and a per-prompt extension editor over them. The shared resolution and eligibility rules
> live in `packages/shared/types/voicemail.ts`, so both clients describe the same caller experience
> the server will actually deliver rather than each re-deriving the fallback.

So the phases below stage only the remaining question: **how calls come to divert into that
pipeline** from the user's device.

**One live prompt (free tier) — under review, likely dropped.** The 2026-07-19 decision was that
free users are limited to **one prompt with `status: 'live'` at a time**, one limit shared across
voicemail and the public prompt page (they're the same prompt lifecycle), making multiple
simultaneous live prompts — and with them the keypad extension menu — a paid affordance. It was to
be enforced server-side in the BFF at prompt create (`POST /api/v1/prompts`) and un-archive
(`PATCH /api/v1/prompts/{postId}/status`). **It was never built, and as of 2026-08-09 the likely
gate is a paid monthly number for voicemail instead** — see the decision log and
[`docs/feature-gates.md`](../../docs/feature-gates.md). Read the routing design below as
*prompt-count-agnostic*: it already is, because `defaultPromptId` is an explicit pin with
newest-live as its fallback, so the same model serves one prompt or twenty.

> The extension editor (2026-08-09) honours that policy literally: it is rendered for **every**
> account rather than hidden behind tier, and states the limitation in its own copy — with a single
> prompt the help text reads *"callers hear the menu once you have more than one prompt to choose
> between"*. Nothing about the editor enforces the gate; the enforcement point is still prompt
> create/un-archive, and that is still unbuilt.

### Phase 1 (build): rewrite *missed* calls

Use the existing **conditional** carrier forwarding (forward-on-busy / no-answer / unreachable). The
user's phone rings normally; only **unanswered** calls divert into the shipped § 2.0 pipeline, where
the owner's prompt greets the caller and the message lands in the inbox. There is **no
live-screening decision** in this phase — the OS/carrier already handled the ring — which is exactly
why the build surface is small: the backend needs **nothing new**; the mobile work is the
forwarding-setup UX and the inbox/recording UI. This is the feature gate that de-risks the whole
effort.

### Phase 2+ (design only): capture-all

To actually *stop the interruption before it rings*, the options are:

- **Unconditional forwarding** — all calls divert to Vox Pop. Simple, carrier-supported, blunt.
- **Give out a Vox Pop number** — the user hands out a Vox Pop-owned number; their real number stays
  private. Clean model, but requires a number-adoption story.
- **Native OS screening** — Android `CallScreeningService` + `RoleManager` (and the default-dialer /
  default-contacts roles, which a greenfield CNG build makes possible) to intercept and screen calls
  natively. **This is the Truecaller-shaped mode (§ 1)**: the app holds the screening role, consults
  the allowlist, and routes screened calls into the § 2.0 pipeline instead of merely blocking them.

  **What the API can actually do (validated 2026-07-19 against the Android docs):**
  `onScreenCall(Call.Details)` fires for calls from numbers **not in the user's contacts**; the
  service must call `respondToCall()` **within 5 seconds**, and the `CallResponse` options are
  exactly: disallow, reject (as if the user declined manually), silence, skip-call-log,
  skip-notification. It **cannot redirect, forward, or answer** the call
  (`CallRedirectionService` exists but applies to **outgoing** calls only). Three consequences:

  1. **Screening decides; carrier forwarding routes.** Native screening cannot itself divert a call
     into the § 2.0 pipeline. The mechanism is composition: `setRejectCall(true)` declines the call
     as-if-manually, and the **same conditional carrier forwarding from Phase 1**
     (forward-on-busy / no-answer) then carries the declined call to the Vox Pop number. Phase 1's
     forwarding rail isn't a stopgap — it stays load-bearing under capture-all. *Must be validated
     per-carrier on real devices* (whether a screening-service reject reliably triggers the
     busy/no-answer forward is carrier-dependent).
  2. **Contacts always ring through** — the OS never screens numbers in the contacts provider.
     This matches the allowlist default ("people in your address book are trusted"), but it means a
     screening rule *against* a contact's number can't be enforced natively. Since this app is also
     the **contacts replacement** (§ 5), the lever is contacts-provider membership: an
     archived/blocked contact can be withheld from the Android contacts provider (kept only in the
     local SQLite DB), which re-exposes their calls to `onScreenCall`.
  3. **The 5-second budget rules out a network round-trip on the hot path.** The allowlist decision
     must come from the local `screening_cache` (§ 4), synced ahead of time — another reason the
     hybrid data model keeps a device mirror of backend-canonical screening rules.

Capture-all is where the **allowlist becomes behavioral** (decides ring-through vs. async).

> **Alternative capture-all — [`cloud-call-routing.md`](./cloud-call-routing.md).** A 2026-07
> carrier deep-dive found the native-screening **reject → conditional-forward** composition above is
> **carrier-fragile** (a local decline surfaces as `SIP 486` *or* a global `SIP 603` depending on the
> carrier's Carrier-Config, and 603 bypasses forwarding). The sibling doc designs the other
> capture-all: **unconditional forwarding (CFU) to the cloud**, with approved callers bridged back to
> the device **over IP** and rung in the **stock Google dialer** (managed `PhoneAccount`). It swaps a
> carrier-controlled unknown for infrastructure we own, and folds in the "Vox Pop as a SIP / voice
> identity provider" idea (DID-bound `sip:` alias). Phase 1 (missed-call rewrite) is unaffected either
> way.

---

## 3. Architecture — greenfield Expo, hybrid data

### Greenfield rewrite

The current `apps/mobile/` is a thin HTTP client (Expo Router + React Query) with no local DB, no
device-contacts/calendar access, and stubbed `people`/`notifications` services. The phone+contacts
paradigm needs a local-first contacts core and native call modules, so we **rewrite greenfield** on
**Expo CNG / prebuild** (not Expo Go — native modules require it) and port only the pieces worth
keeping (audio/reply/recording — see § 10). Stack: Expo Router, **op-sqlite** (FTS5 + JSI speed),
Firebase phone auth (kept), `@tanstack/react-query` for server reads, `expo-contacts`,
`lucide-react-native`, and **NativeWind v5 / Tailwind v4** with the palette generated from
`packages/design-tokens` (see `specs/design-system.md` § 1 — the earlier hand-copied
`src/theme.ts` drifted and has been removed).

### Hybrid data model — canonical split per category

A phone+contacts replacement must open instantly and work offline, so the device runs a unified
**op-sqlite** database. But this is **not** pure local-first (the Kinship model where SQLite is the
only truth and the cloud is just an encrypted blob): two hard constraints forbid it —

1. **Telephony must evaluate the allowlist server-side.** When a call hits the IVR, `apps/telephony`
   decides ring-through vs. async; it cannot read a device-only DB. Screening rules stay
   backend-canonical (`ScreeningRuleRecord`, CRUD shipped 2026-06-06).
2. **The web dashboard shows the same CRM.** Notes/tags/lifecycle/score must be visible on
   `apps/web` too, so they cannot live only on the phone.

So canonical ownership is decided **per data category**:

| Data | Canonical home | On device | Rationale |
|---|---|---|---|
| **Raw contacts** (name, number, avatar) | **Device / local SQLite** | source of truth | Privacy posture (§ 7): on-device normalize+hash; raw PII is **never canonical** server-side. Only hashed numbers leave the device. |
| **CRM enrichment** (notes, tags, `lifecycleStatus`, `relationshipScore`, `cadenceDays`, `lastInteractionTs`) | **relationships service** (`enrichments/people/items/{viewerUid}_{targetUid}`) | mirror + offline edits | Needs cross-device + web-dashboard visibility. Already per-viewer-keyed; we extend the schema (§ 5, § 7). |
| **Screening rules / allowlist** | **BFF** (`apps/vox-pop-api`, `ScreeningRuleRecord`, CRUD at `/users/me/screening`) | cache | Telephony evaluates it server-side at call time. |
| **Inbox / voicemails** (replies + AI) | **Antiphony** (canonical reply posts) + **BFF** app-enrichment + `functions` (AI) | cache | Already canonical, enriched async. |
| **Discovery directory** (`HMAC(e164)` → uid) | **relationships service** | n/a (opt-in upload) | Opt-in shared index for contact resolution. Hashed at rest; no plaintext (§ 7). |

### Sync engine

The device holds raw contacts + **mirrors** of CRM/screening/inbox rows, plus an **outbox** for
offline writes. On connectivity it **flushes the outbox** (push) and **pulls deltas** (reconcile).
Conflict resolution = **per-field last-write-wins** via `updatedAt` — single-user/multi-device is
low-contention, so LWW is enough for MVP. The relationships-service **bulk list/delta endpoint** (§ 7,
new) makes the pull efficient; today only per-target GET/POST exist.

### Two reconciliations baked in

- **"Blocked" is a screening rule, not a lifecycle state.** Lifecycle = `active` / `dormant` /
  `archived` (the "Attic": hidden from the main list, still FTS-searchable). Blocking is expressed
  as a `ScreeningRule { action: 'screen' }` — the behavioral truth telephony reads. This avoids two
  competing block flags.
- **Relationship score is backend-computed.** Relationships service stores `relationshipScore`; inputs
  (`cadenceDays`, `lastInteractionTs`) sync up; a decay computation (compute-on-read, or a daily
  `functions` sweep) keeps web + mobile showing the same number.

---

## 4. Local data model (op-sqlite)

The on-device schema (illustrative — finalized in the Phase-0 build):

- **`contacts`** — `id` (uuid), `name`, `phone_e164`, `phone_hash`, `avatar_uri`,
  `lifecycle_status` (`active`/`dormant`/`archived`), `last_interaction_ts`, `cadence_days`,
  `relationship_score` (cached from backend), `target_uid` (resolved VoxPop uid, nullable),
  `updated_at`. **Source of truth for raw contact fields.**
- **`crm_enrichment_mirror`** — local mirror of the relationships-service record keyed by `target_uid`:
  `notes`, `tags`, plus the server-owned `lifecycle_status` / `relationship_score` / `cadence_days`
  / `last_interaction_ts`, `updated_at`. Reconciled via delta pull.
- **`screening_cache`** — local cache of `ScreeningRuleRecord` rows for display/edit (canonical in
  the BFF).
- **`inbox_cache`** — local cache of voicemail/reply views + AI fields (canonical in
  Antiphony + BFF app-enrichment).
- **`outbox`** — pending offline writes (entity, op, payload, `created_at`) flushed on connectivity.
- **FTS5 virtual table** over contact `name` + `notes` + `tags` so the **Attic stays searchable**
  even though archived contacts are hidden from the main list.

---

## 5. Contacts / CRM — lifecycle, Attic, score & cadence

The contacts experience is the "anti-junk-drawer" half of the product, adapting the useful concepts
from the Kinship notes (and explicitly *not* the rest — see § 10 deferred list).

- **Lifecycle + the Attic.** Every contact has a `lifecycleStatus`: `active`, `dormant`, or
  `archived`. **Archived = "the Attic"**: hidden from the main list to reduce cognitive load, but
  **never destructively deleted** and **always FTS-searchable**. (Blocking is a screening rule, not
  a lifecycle state — § 3.)
- **Relationship score + cadence.** Each contact carries a `cadenceDays` (desired days between
  contact) and a **decay-based `relationshipScore`** computed server-side from `lastInteractionTs`
  vs. cadence. This drives "who to reconnect with" surfacing and, later, any grooming UX.
- **Where it lives.** These four fields (`lifecycleStatus`, `relationshipScore`, `cadenceDays`,
  `lastInteractionTs`) are **added to the relationships-service `PersonEnrichmentRecord`** (§ 7) so they
  sync across mobile ↔ web, mirrored locally for offline edits.

### Two surfaces, because the canonical split has two halves (BUILT)

The canonical split in § 3 is not just a storage decision — it decides what a screen can honestly
show. Neither source can render a person alone: the backend is **not allowed** to know a caller's
name (§ 7), and the device cannot know how often they have replied. So the app has two surfaces and
one join, rather than one screen pretending to a single source of truth:

| Surface | Question it answers | Canonical source |
|---|---|---|
| **Relationships** tab (`app/(tabs)/relationships.tsx`) | "who have I actually exchanged voice with?" | BFF `GET /people` (+ `/merge-map`), **named by the device address book** where the two resolve to the same person |
| **Address book** (`app/contacts/`) | "every number I have" — incl. the ones that never called | device / local SQLite; owns lifecycle, the Attic, and FTS search |

- The join is **display-time only** and keyed on E.164 (plus `contacts.target_uid` once the § 7
  import writes it). It never writes a device name back to the server, which is what keeps raw PII
  from becoming canonical server-side. A contact stored without its country code deliberately does
  not match — a wrong match puts someone else's name on a voicemail, which is worse than no name.
- **Precedence when both have a name:** the viewer's own CRM label (`PersonEnrichmentRecord
  .displayName`, editable on either platform) → the device address-book name → the target's own
  profile name → handle → "Anonymous". The CRM label wins because it is the field the person screen
  edits; a device name that outranked it would make that field look broken.
- Per-viewer notes, tags and the label are written **through the outbox**
  (`entity: 'crm_enrichment'` → `POST /people/{uid}/notes`, a merge-write, which is what makes a
  late flush safe). They are the outbox's first real users; the `screening` branch is still stubbed.
- The activity timeline reads the local `inbox_cache` by author uid rather than re-fetching, so it is
  instant and works offline. The authoritative all-time count stays the rollup's `totalReplies`.

---

## 6. Screening — allowlist with time-boxed exceptions

"Who gets through" is an **allowlist**: known/trusted callers ring through; everyone else goes async.
Users need **temporary, self-expiring exceptions** — *"I'm waiting for a callback from Delta; let
this number through for the next hour."*

The data model is **already shipped** (`ScreeningRuleRecord`, owned by the BFF — routes at
`/api/v1/users/me/screening` in `apps/vox-pop-api`, domain logic in
`packages/hosted/services/screening.ts`; canonical user-authored config, CRUD shipped ungated
2026-06-06):

```typescript
// packages/shared/types/records.ts
ScreeningRuleRecord {
  id: string
  ownerId: string
  e164: string                 // the caller number this rule matches
  label: string | null         // "Mom", "Delta Airlines"
  action: 'allow' | 'screen'   // allow = ring through; screen = async
  source: 'manual' | 'contact-sync' | 'callback'  // provenance
  expiresAt: Timestamp | null  // null = permanent; set = time-boxed exception
  createdAt: Timestamp
}
```

- **Time-boxed exceptions** are an `allow` rule with `expiresAt` set. Expiry is enforced at
  read/evaluation time (+ a cheap TTL sweep); no scheduler needed for the rule itself.
- A scheduled callback (§ 8) **auto-inserts** a time-boxed `allow` rule (`source: 'callback'`) so the
  bridged call rings through.
- **Gating timeline:** under Phase-1 missed-call-only capture these rules are
  **informational/foundational** — stored and editable, but not yet gating ring-through (the carrier
  already decided). They become **behavioral when capture-all lands** (Phase 2+).

The Phase-1 mobile work is the **screening UI** (add/remove rules + time-boxed exceptions) against
the existing endpoints, cached locally per § 4.

---

## 7. Contact sync + the discovery directory

Contact sync exists to **seed and resolve the allowlist** (your address book is the natural source
of "people I trust to ring through") and to put names on inbound voicemails.

### Import & privacy posture

- **Import** the device address book (explicit consent) and resolve numbers against the user's
  existing repliers and screening rules.
- **On-device normalization + hashing** first; upload only what's needed to match. Raw contact PII
  is **never canonical** server-side — mirrors the existing decision to keep replier phone numbers in
  Firebase Auth, not Firestore records.
- **Home for the durable data:** the **BFF** (`apps/vox-pop-api`) under `/api/v1/people/*`. The CRM
  fields (§ 5) live on `PersonEnrichmentRecord`. (This was briefly its own `apps/relationships/`
  deployable; it folded into the BFF 2026-07-25 — see `specs/data-separation.md` § Where it lives.)

### The discovery directory (opt-in, hashed)

A Bluesky/Signal-style **`HMAC(e164) → uid` directory** of VoxPop users who have **opted in**, used
to resolve a host's address book against known accounts. Separating the two layers resolves the
privacy worry:

- **The directory** is the shared, sensitive set — store `HMAC-SHA256(e164, server-side pepper)`,
  **never plaintext at rest**. Owned by the BFF.
- **The host's own resolved contacts** don't need hashing *from the host's view* — they already own
  their address-book plaintext. Hashing protects everyone *else's* verified numbers, not the host's
  own data. So "first-party data for the host" and "privacy for the verified population" aren't in
  tension; they're different layers.

**Defaults (overridable):**

- **Opt-in is its own consent**, enrolled at **phone verification on the public pages** — *separate*
  from call-forwarding setup. Verifying your number to forward missed calls must **not** silently
  enrol you in the directory (the exact move that burned Bluesky/Facebook). A distinct "let people
  who have your number find you on VoxPop" toggle.
- **MVP hashing = transient server-side HMAC**: the device sends normalized E.164 over TLS; the
  relationships service hashes, matches against the index, discards plaintext, and persists only the HMAC
  + uid. Keeps the pepper server-side.
- **Hardening follow-up = blind pairwise hashing** (Argon2id) so the server never sees plaintext at
  all. Known upgrade path, **not** MVP (§ 10 deferred).
- On a match, write a `tel:`→`uid:` link into the person's `aliases` (the `aliases` field already
  exists and supports `tel:` / `uid:` / `did:` / `handle:` / `mailto:` scheme prefixes).

### Relationships-service changes this implies

Detailed in [`people-enrichment-split.md`](../archive/people-enrichment-split.md):

1. **Extend `PersonEnrichmentRecordSchema`** (`packages/shared/types/records.ts`) with
   `lifecycleStatus`, `relationshipScore`, `cadenceDays`, `lastInteractionTs`.
2. **Add a bulk list/delta endpoint** to the BFF's `/api/v1/people/*` (today only per-target GET/POST) for
   efficient device pull/reconcile; domain logic in
   `packages/hosted/services/person-enrichments.ts`.
3. **Discovery directory + `importContacts` RPC** (align with the people-lexicon naming:
   `importContacts`, `mergeContacts`, `removeData`); opt-in enrolment + HMAC matching.
4. **Backend score computation** (compute-on-read or a `functions` decay sweep).

The existing **merge-map** (`GET /people/merge-map`) and per-viewer notes/tags/aliases stay as-is.

---

## 8. The escape hatch — scheduled callbacks (design only)

The feature that makes the whole thesis trustworthy: a caller who reaches the async system can
**propose a time** to actually talk; the receiver accepts with one tap; at the agreed time Vox Pop
calls the **caller** first, confirms they're ready, then **bridges the receiver** — the receiver
never waits or dials. Cancellation notifies the caller. A time-boxed `allow` screening rule
(`source: 'callback'`) is auto-inserted around the agreed time so the bridge rings through even
under capture-all.

- **Record:** a canonical `CallbackRequestRecord` owned by the BFF; execution (outbound dialing,
  bridging, fire-at-T timer) is tier-2 telephony.
- **Scheduling:** Cloud Tasks (delayed enqueue) for precise fire-at-T — the **first time-based
  execution primitive in the stack** — with an optional low-frequency Cloud Scheduler sweep as a
  safety net.
- **Bridging:** `apps/telephony/`, reusing the existing Twilio adapter and the outbound-verify-call
  precedent.

**No implementation this round.** Full design — state machine, retry/abuse policy, timezone
handling, paid-gate shape — in [`callback-scheduling.md`](./callback-scheduling.md).

---

## 9. Where the mobile app lives — codebase & hosting

The "separate brand" framing tempts a premature repo split. It shouldn't happen yet.

### Codebase

- **Stays in the private monorepo at `apps/mobile/`.** Root workspaces are `apps/*` / `packages/*` /
  `functions`; mobile is `@vox-pop/mobile` consuming `@vox-pop/shared` via a workspace `*` dep.
- **Closed-source, not part of the public carve-out.** Resolved 2026-04-23. Staying in-repo
  preserves **atomic type changes** across mobile ↔ BFF ↔ telephony ↔ relationships. The prior Expo
  app was **deleted 2026-06** (`apps/mobile/` is currently an empty slot; its package.json/workspace
  are gone), so the greenfield build **recreates** the workspace there — new app, same path.
- **Brand ≠ directory.** The new brand is a **client-config/presentation layer**: app name,
  `scheme`, deep-link domain in `app.json`; new Android package; store
  listings; possibly a distinct EAS project. It runs against the **same Firebase project, same
  BFF, same relationships service, same inbox data**. Do **not** rename `apps/mobile/` or the
  `@vox-pop/mobile` workspace for branding.

### Schema-placement rule (important)

Schemas that are part of an **API contract** (request/response shapes the BFF or relationships
service validates) go in `packages/shared` (`@vox-pop/shared`) — the workspace contract package
that mirrors the Antiphony platform's shapes. It is **not** published; the `@antiphony/shared` on
npm is the platform repo's own package. Keep purely mobile-private/UI types (and the
**local SQLite schema**) inside `apps/mobile`. Apply this deliberately to the new contact-sync /
discovery-directory request shapes and to the `PersonEnrichmentRecord` field additions.

### When a repo split *would* be justified (document the trigger; don't do it now)

A hard brand divergence, an independent release cadence, or a deep native-platform fork. If that
happens, `@vox-pop/shared` would need to be published (it is `private: true` today) so it could be
consumed as a package instead of a workspace link.

### Hosting

- **The app itself:** no server hosting — EAS build → Play Store (Android-first) / App Store; FCM for
  push; a deep-link domain for `p/[handle]/...`.
- **Backend services it talks to (unchanged):** the BFF `apps/vox-pop-api` (Hono on Cloud Run — the
  single API origin, fronting Antiphony at `api.antiphony.dev`), telephony (App Hosting, private
  tier-2), relationships (App Hosting, private tier-2), functions (Cloud Functions).
- **New services this strategy implies:** callback scheduling lives in `apps/telephony/` + Cloud
  Tasks (§ 8); contact-sync resolution + discovery directory + identity-merge live on the BFF's
  `/api/v1/people/*` surface (§ 7). A spam directory (§ 11) would be external/AT-Proto-hosted, not a
  core service.

---

## 10. Phased build plan + feature gates

Design captured here; code is a later round.

**Phase 0 — Greenfield skeleton + local-first contacts core**
- New Expo app (CNG/prebuild): expo-router, theme port, Firebase auth, api-client +
  telephony-client ports. *(Originally "Firebase phone auth (kept)". Superseded 2026-07-31 —
  AT Protocol is now the primary sign-in and phone the linked secondary; see § 12. Phone auth is
  kept in the sense that matters: it is still the mechanism, just behind Settings rather than at
  the front door.)*
- op-sqlite schema + FTS5 (§ 4); sync engine (outbox write-behind + pull/reconcile).
- `expo-contacts` import → local contacts; contact list + detail (the "contacts app"). *(Built — see `apps/mobile/README.md`; hashing deferred to Phase 2.)*
- Lifecycle + Attic (main list hides archived; search includes it).

**Phase 1 — Call-killer core (recover keepers + screening)**
- Recover the audio/reply/inbox/recording pieces worth keeping **from git history** (the old Expo
  app was deleted 2026-06; these components no longer exist in the tree): `AudioPlayer`,
  `PlaybackWaveform`, `AudioWaveform`, `RecordingFlow`, `ReplyListItem`, `InsightBadge`,
  `NotesField`, and the audio hooks (`useAudioPlayback`, `useAudioRecorder`). Treat them as
  reference material, not drop-ins — they predate the BFF wire shapes.
- Missed-call forwarding setup (recover `CallForwardingSetup` + `useCallForwarding` the same way).
- **Voicemail routing UI** against the shipped `/users/me/voicemail` config routes (§ 2.0): pick the
  default prompt; manage keypad extensions (the extension menu needs ≥2 live prompts to mean
  anything — a product fact, not a tier gate; see § 2.0 on the one-live-prompt limit being under
  review).
- Screening allowlist UI against `ScreeningRuleRecord` + time-boxed exceptions (§ 6). *(Built.)*
- Inbox reframed as voicemail; relationship-score + cadence display.

**Phase 2 — Relationships-service work + contact sync** (the "maybe parts of identity" piece)
- Extend `PersonEnrichmentRecordSchema`; add the bulk list/delta endpoint; backend score
  computation (§ 7).
- Discovery directory: opt-in enrolment at phone verification, `importContacts` RPC, transient
  server-side HMAC matching → `tel:`/`uid:` aliases.
- **The client half is BUILT ahead of this** (§ 5, "Two surfaces"): the Relationships tab reads
  `GET /people` + `/merge-map`, writes notes/tags/label through the outbox, and surfaces identity
  merge. It needs none of the endpoints above — which is the useful finding. What each one unlocks:
  the **delta endpoint** turns the roster into a real offline mirror (today it is network-only); the
  **schema extension** turns on score/cadence display; the **discovery directory** populates
  `contacts.target_uid`, which is what extends the device-name join past phone callers to atproto
  repliers (the join already prefers that column).

**Deferred / design-only (documented, not built):** Pruning Mode (swipe grooming), paste-to-contact,
calendar & call-history context-mining (wanted, but too much for MVP), capture-all (§ 2), scheduled
callbacks (§ 8), client-side-encrypted sync, blind-pairwise (Argon2id) discovery hardening, spam
directory (§ 11).

### Feature gates (see [`docs/feature-gates.md`](../../docs/feature-gates.md))

**Dedicated number**, **capture-all** and **scheduled callbacks** are the natural consumer paid
features, and all three carry `recurring_cost` — every one of them is a Twilio line or a Twilio leg.
They are ungated today only because none of them is built.

The **one-live-prompt limit** (§ 2.0) was a fourth. It is now formally dead: `prompts.live-limit` is
`superseded` in [`docs/features.yaml`](../../docs/features.yaml), because a second live prompt costs
nothing to serve. It was the second `willingness_to_pay` gate to be proposed and dropped — the other
was "advanced analytics", dropped 2026-08-13 — and the catalog now holds none. Every paid entry has
a real invoice behind it. The paid monthly number for voicemail is the direction that absorbs it:
gate the thing with the recurring cost, not the thing that is merely valuable.

> **The ship-ungated era is over.** That policy ran its one consolidated pass on 2026-08-13 and
> closed. A mobile gate now lands in the same change as the feature it guards, following the 6-step
> checklist in [`docs/feature-gates.md`](../../docs/feature-gates.md). The server side is already
> waiting: `requireCreatorPro()` exists in both the BFF and telephony, and both emit the same
> `TierRequiredError` shape for `apps/mobile` to branch on.

---

## 11. Spam directory — exploratory (research, not committed)

A long-shot: an **open directory of spam numbers** (possibly on AT Protocol) so the screening layer
can auto-route known spam to async without each user reinventing the wheel.

**Lead with the risk** — dangerous if done naively: defamation/reputation harm from labeling a real
number "spam"; **poisoning** by coordinated false reports; **false positives** eroding the core trust
promise; **privacy** (a public ledger of "who is a spammer" is a surveillance surface).

**Guardrails if ever built:** community/aggregate **signals** not unilateral labels; **confidence
thresholds** before any auto-action; a clear **appeal/removal** path; never publish raw reporter
identity; default to *suggest*, not *block*. Hosting is out of scope — this is research.

**North star (years out, framing only):** infrastructure a **telecom** could adopt to sunset legacy
voicemail / voice — async-first calling as a carrier feature. Non-actionable now; recorded so the
near-term design doesn't foreclose it.

---

## 12. Decision log

- **2026-06:** Mobile = consumer call-killer **+ contacts replacement**, separate brand, shared
  backend; web stays the business surface. **Android-first** (more permissive call handling).
- **2026-06:** **Greenfield rewrite** on Expo CNG; port only audio/reply/recording.
- **2026-06:** **Hybrid data model**, canonical split per category (§ 3); op-sqlite local DB +
  outbox + LWW sync. Not pure local-first.
- **2026-06:** Kinship concepts adopted = **lifecycle + Attic**, **relationship score + cadence**
  (backend-computed). Deferred = Pruning Mode, paste-to-contact, calendar/call-history mining,
  encrypted sync.
- **2026-06:** "Blocked" is a screening rule, not a lifecycle state.
- **2026-06:** Phase-1 gate = rewrite *missed* calls only (reuse conditional forwarding).
- **2026-06:** Screening = allowlist + time-boxed exceptions; data model shipped 2026-06-06, behavior
  wires at capture-all.
- **2026-06:** **Discovery directory** = opt-in (separate consent at phone verification), hashed
  `phone→uid`; MVP transient server-side HMAC, blind-pairwise as hardening.
- **2026-06:** Callback scheduling and capture-all are design-only this round.
- **2026-06:** Spam directory is research-only, risk-first.
- **2026-06:** Mobile stays in `apps/mobile/` (private monorepo); brand is a config layer, not a move.
- **2026-04-23:** Mobile closed-source, not in the public carve-out.
- **2026-07-19:** Spec revalidated post-Stream-4: canonical homes are now the **BFF**
  (`apps/vox-pop-api`) + **Antiphony** platform; `core-api`/`packages/core` references retired. The
  server-side call pipeline (call → telephony → BFF → prompt-audio greeting → voicemail as
  Antiphony reply post, plus `/users/me/voicemail` routing config) is **shipped** — mobile phases
  now cover only the device side.
- **2026-07-19:** Positioning sharpened: the Phase-2 native-screening mode is explicitly the
  **Truecaller-shaped** product — hold the call-screening role, route screened calls into the
  pipeline instead of blocking.
- **2026-07-19:** ~~**Free tier = one live prompt at a time**~~, shared across voicemail and the
  public prompt page; multiple live prompts (and the keypad extension menu) are paid. Recorded in
  `docs/feature-gates.md`; ships ungated per policy. No grandfathering question — there are no live
  free users pre-beta, so the hard limit applies from day one. — **Superseded 2026-08-09** (see
  below): never built, and probably replaced by a paid monthly number for voicemail.
- **2026-07-31:** **Mobile sign-in is AT-Proto-primary, phone-secondary**, via a **web-brokered
  handoff**. This resolves a contradiction: the Phase-0 scaffold's code comments
  (`app/login.tsx`, `src/auth/dev-login.ts`) said Phase 2 would replace phone OTP with AT-Proto
  OAuth, while § 10 above said "Firebase phone auth (kept)" and no decision here covered it.
  Mechanism: the app posts a handle + a locally-generated `verifier` to apps/web's
  `authorize-login`, drives PDS consent through `expo-web-browser`, and apps/web's callback parks
  the minted Firebase custom token in a BFF one-time-code store and deep-links only the code back
  over `voxpop://auth/callback`; the app redeems it via `exchange-code`. The verifier never
  appears in the deep link, which is what stops another app that registered the `voxpop://` scheme
  from spending an intercepted code. Native `@atproto/oauth-client-expo` was rejected for now —
  the BFF authenticates Firebase ID tokens and Antiphony holds the PDS session server-side, so a
  device-held DPoP session buys nothing today, and it would cost a new native dep plus a second
  client-metadata doc with a reverse-domain redirect URI. **Consequence:** an account can now
  exist with no phone number, so `LinkPhoneCard` in Settings is load-bearing, not a nicety —
  forwarding (§ 2), the discovery directory (§ 7) and voicemail↔reply identity all key on the
  number. *Hardening not yet done:* Android App Links (`assetlinks.json` + a verified `https://`
  redirect) would remove scheme-hijacking structurally and reduce the verifier to belt-and-braces.
- **2026-07-19:** **Capture-all mechanism resolved** against the Android `CallScreeningService`
  docs: the API cannot redirect/forward/answer an incoming call, so native screening *decides*
  (reject within the 5-second `respondToCall` window, from the local screening cache) and
  **carrier conditional forwarding routes** the declined call into the § 2.0 pipeline. Contacts are
  never screened by the OS; per-contact screening works via contacts-provider membership (the
  Attic withholds archived contacts from the provider).
- **2026-08-01:** **Same brand for now, and mobile is the consumer client of the *same* product** —
  not a separate product on shared infrastructure. The framing is **TweetDeck (web) vs Twitter
  (mobile)**: one account, one data set, one brand; web is the power surface for managing a
  portfolio, mobile is the mainstream surface for the everyday job. This **supersedes** the
  2026-06 "separate brand" line in § 1 / § 9 and softens the two-products table there — the
  *audiences* still differ, but they are no longer different products. **Consequence:** feature
  overlap between the surfaces is now expected rather than a smell, so app-layer reads (prompts,
  replies) legitimately appear on both. Mobile is also where the **hard free/paid lines** will be
  drawn; per house policy those are recorded in `docs/feature-gates.md` and ship ungated until the
  one consolidated pre-beta pass.
- **2026-08-01:** **The mobile data layer is wired to the BFF.** Until now every screen read an
  `inbox_cache` that nothing ever populated — `apiClient` had no callers, there were no
  `useQuery` call sites at all, `sync()` was never invoked and `pullDeltas()` returned 0, so the
  app was a shell that could only ever render empty states. The read path is now
  **cache-first, network-refreshed**: `refreshFeed()` pulls `GET /replies/feed` (the same endpoint
  the web dashboard's Replies tab uses), writes through to `inbox_cache`, and returns
  `listCached()` — so the online and offline renders run identical code. Prompts are
  **network-only by decision** (no table, no migration, no second reconciliation in the sync
  engine); React Query's in-memory cache covers the realistic warm-open case.
- **2026-08-09:** **Mobile has first-run onboarding, and its gate is not apps/web's.** Web decides
  with `getRedirectPath` — `user.handle ? '/' : '/onboard'`. That test is very nearly dead on
  mobile: AT-Proto OAuth is the only sign-in, and the BFF's `system/atproto/signin` *derives* a
  handle (and a display name, from the Bluesky handle's first label) inside the same transaction
  that links the identity, so a brand-new account already has a handle by the time the app can
  ask. A handle-only gate would therefore send every first-run user straight to an empty inbox,
  which is the hole the feature exists to close. The gate has **two ways in**: `!handle` (or no
  profile document) means onboarding is *required* and unskippable — server truth, survives a
  reinstall, and age is deliberately not consulted on that branch; and a **new account** (created
  within `NEW_ACCOUNT_WINDOW_MS`, 24h, read off `createdAt`) that a **device-local flag**
  (`app_flags` table, SQLite migration v4, keyed by uid) says this install has not already
  introduced itself to means it is *offered* and skippable. Both halves of that second condition
  are load-bearing in opposite directions: the flag alone would show the flow to everyone who
  installs the app, including a web-dashboard user of two years' standing, for whom it is pure
  noise; account age alone would re-show it on every launch for a day. Together: **new accounts
  get it once, nobody else gets it at all.** The flag is local because the server genuinely cannot
  tell a derived handle from a chosen one, and SQLite rather than AsyncStorage because op-sqlite is
  synchronous over JSI — the gate reads it during the render that picks the destination, so there
  is no frame in which the inbox can paint first. Loop-safety survives the extra condition, since
  account age only ever decays *towards* ready. `app/login.tsx` now replaces to the gate rather
  than to the tabs, since the account the flow exists for is signed in for the first time exactly
  there. *Consequence for local testing:* the seeded dev user is not a new account, so
  `npm run seed:dev` (fresh `createdAt`) is what makes the flow reachable via dev-login.
- **2026-08-09:** **Three steps, not web's two — the third is § 2 itself.** Handle, then name and
  bio, then *what this app does*. Finishing on web lands you on a dashboard that demonstrates the
  product; finishing here lands you on an inbox that is empty and stays empty until calls divert
  into it, and an empty list is the worst place to first learn that missed calls come here and
  that the caller hears your own prompt. The step is not a welcome slide: it sits directly next to
  the action it argues for, and its primary button hands off to `/settings/calls`.
- **2026-08-09:** **Phone linking stays OUT of onboarding, and is named in it.** The number is
  load-bearing — forwarding (§ 2), the discovery directory (§ 7) and voicemail↔reply identity all
  key on it, and AT-Proto sign-in means an account can have none (the 2026-07-31 entry). But an
  SMS round-trip ninety seconds into a first run spends the most fragile moment in the funnel on a
  carrier request neither side controls, and it fronts the directory-enrolment consent (§ 7, a
  *separate* consent by decision) at the one moment the user has no basis to answer it. So step 3
  states the number as the forwarding prerequisite and routes to `/settings/calls`, where
  `CallForwardingSetup` already asks for it as the wizard's first field. Nothing is deferred except
  the moment of asking. `LinkPhoneCard` keeps its home under Account & security, as the account's
  phone number (relabelled from "two-factor" 2026-10-28: nothing asks for it at sign-in).

- **2026-08-09:** **The one-live-prompt free-tier limit is under review and probably going away**,
  superseded by gating **voicemail behind a paid monthly number**. The 2026-07-19 limit (§ 2.0,
  below) was never built. The reasoning for the change: a number is a real recurring cost
  (~$1.15/mo per dedicated DID), while a second live prompt costs nothing to serve — so the number
  is where a paywall has a cost story behind it and the prompt cap did not. Consequences if it is
  dropped: the keypad **extension menu** stops being a paid dependent and becomes generally useful,
  and the create-prompt upsell has nowhere to attach. Nothing in the shipped code has to change
  either way — voicemail routing is already prompt-count-agnostic (`defaultPromptId` is an explicit
  pin, newest-live is only its fallback), and apps/mobile's create-prompt flow quotes whatever 403
  the BFF returns verbatim. **Not yet a decision** — recorded so nobody builds the prompt-count gate
  against a plan that is on its way out. See [`docs/feature-gates.md`](../../docs/feature-gates.md).

- **2026-08-09:** **The Firebase client SDK is out of apps/mobile — identity phase 4.** The app was
  the last consumer of `sessionVerifier`'s Firebase-ID-token branch (the docblock also named
  apps/embed, which was simply wrong: embed ships no Firebase dependency and never authenticates in
  the iframe). It now carries the **opaque `vps_` session** every other Vox Pop client carries.
  *Why `vps_` and not the BFF-signed session JWT the 2026-08-08 identity work gave apps/web:* the
  JWT's one advantage is **offline verification**, which exists to serve the RSC gate on every
  protected page render — nothing on a handset verifies anything offline, since every mobile request
  crosses the network to the BFF regardless. What comes attached to the JWT is actively wrong here: a
  15-minute TTL renewed by a rotating refresh family with reuse detection, against a client that
  flushes an op-sqlite outbox from several concurrent requests on resume, and whose renewal has no
  `middleware.ts`-shaped chokepoint to live in. *What it cost to keep:* a `checkRevoked` round trip
  to the Firebase Auth backend on **every authenticated request**, the
  `iam.serviceAccounts.signBlob` grant kept alive for one code path, and — the largest one — a test
  firewall, since `apiClient` importing `@react-native-firebase/auth` made every BFF-calling service
  unloadable under vitest (the reason `account-wire.ts` / `voicemail-wire.ts` / `prompt-wire.ts`
  exist as split-out pure halves). *Mechanism:* the AT-Proto ceremony is **unchanged** — same
  web-brokered handoff, same verifier, same deep link — only the last two steps moved. apps/web's
  callback stops asking `system/atproto/signin` for a custom token, calls the existing
  `/system/auth/browser-session` with the uid it already has, and parks the `vps_` token (plus the
  uid, which the app needs for the onboarding flag table and push registration before any read
  returns it) in the handoff store; `exchange-code` answers `{ sessionToken, user: { uid } }`.
  **No new BFF endpoint.** *Consequences:* a 401 is terminal (nothing to refresh — the force-refresh
  retries are deleted, and the client clears the session so the app routes to /login); sign-out now
  calls `POST /auth/otp/revoke` and actually ends the session server-side, where `auth().signOut()`
  only forgot it locally; `@react-native-firebase/app` **stays** because `expo-notifications` needs
  the FCM config from `google-services.json`, so this removes two npm deps and one native auth SDK,
  not Firebase from the device. *Storage is AsyncStorage, deliberately:* RNFirebase persisted its
  refresh token in unencrypted SharedPreferences, so this is parity, and moving to
  `expo-secure-store` is a real improvement that should land as its own change where the native
  build can be verified. *Also fixed in passing:* mobile's dev-login had been broken since identity
  phase 2, which stopped returning the `customToken` it parsed for. Full argument and the phased
  plan: [`docs/archive/mobile-identity-cutover.md`](../../docs/archive/mobile-identity-cutover.md).

  > **Superseded in part, 2026-08-12.** The mechanism above is accurate for what
  > shipped on 2026-08-09 and is left as written; the credential it chose has
  > since been replaced. Credential-collapse phase 3c moved the app onto the
  > session JWT + refresh token, and phase 4 deleted `vps_` outright. So: a 401
  > is **not** terminal any more (the store renews through a single-flight
  > mutex), sign-out calls `POST /auth/session/revoke` rather than the deleted
  > `POST /auth/otp/revoke`, and `exchange-code` answers with the JWT pair. The
  > 30-day idle tolerance `vps_` gave was kept, as a property of the *client*
  > rather than the tier — see `SessionClient` in `@vox-pop/shared`. What did not
  > change: the AT-Proto ceremony, AsyncStorage, and `@react-native-firebase/app`
  > staying for FCM.

- **2026-08-09:** **apps/mobile can record.** Audio capture (`expo-audio`) plus the create-prompt
  flow shipped — a modal composer off the Prompts tab, uploading via `POST /api/v1/audio/upload`
  and writing through `POST /api/v1/prompts`. Two consequences worth noting here: the recording is
  persisted to disk until the server confirms the post (losing a take is the worst outcome in the
  flow), and the Prompts tab's greeting card became a **picker writing `defaultPromptId`** rather
  than a recency-derived readout — which is what makes the surface honest if the prompt cap does go
  away and accounts start holding several live prompts. Web's AI title generation is **not** ported:
  it depends on the Web Speech API and Chrome's on-device Prompt API, neither of which has a React
  Native equivalent short of a transcription service.

---

## 13. Open questions

- ~~Brand name for the consumer app~~ — **deferred 2026-08-01**: mobile ships under the *same*
  brand as web for now (§ 12), so there is no second name to choose until that changes.
- ~~Whether `CallScreeningService` can redirect a screened call into the pipeline~~ — **resolved
  2026-07-19**: it cannot (allow/reject/silence only; `CallRedirectionService` is outgoing-only).
  Mechanism is reject + carrier conditional forwarding (§ 2). What remains open is the narrower
  empirical question: **per-carrier device testing** that a screening-service reject reliably
  triggers forward-on-busy/no-answer.
- Whether archiving the prompt a caller currently reaches should prompt the user to pick a new
  voicemail default, or fall back silently to the newest-prompt rule. (Partly answered in the UI as
  of 2026-08-09: both clients now *report* the fallback, including the `stale-pin` case where a
  pinned prompt is gone. What is still open is whether to interrupt the archive itself.)
- Sync conflict policy beyond LWW if multi-device contention ever shows up.
- Discovery-directory governance: how aggressively to surface "found on VoxPop," and the
  blind-pairwise migration timing.
- Spam directory: pursue at all, and if so under what governance?
