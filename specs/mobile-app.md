# Spec: Mobile App — the "phone + contacts replacement"

> **Status (2026-06):** Unified spec. This is the **single source of truth** for the mobile app —
> product strategy, capture phases, architecture, data model, screening, contact sync, and the
> callback escape hatch. It supersedes and absorbs the former `specs/consumer-call-app.md` (now a
> redirect stub). The scheduled-callback subsystem keeps its deep design in
> [`callback-scheduling.md`](./callback-scheduling.md) (summarized in § 8). The relationships-service
> CRM/discovery work is detailed in [`people-enrichment-split.md`](./people-enrichment-split.md).
>
> **This round produced docs + plan only — no code.** The build is phased in § 10.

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

**Android-first.** We target Android first because it is the more permissive platform for call
handling — `CallScreeningService` / `RoleManager` (default-dialer/contacts role) make a genuine
phone-replacement possible. iOS can only *label/block* via CallKit Call Directory, never silently
intercept or reroute arbitrary inbound calls. That asymmetry shapes what "capture-all" can mean per
platform (§ 2) and is why iOS is a fast-follow, not the launch target.

---

## 2. Capture model — phased

"Capture every call" is the thesis, but it's a device/carrier/OS problem, not a backend one. We
stage it so Phase 1 ships on infrastructure that already works.

### Phase 1 (build): rewrite *missed* calls

Use the existing **conditional** carrier forwarding (forward-on-busy / no-answer / unreachable). The
user's phone rings normally; only **unanswered** calls divert to Vox Pop, where the IVR captures an
async voice message that lands in the inbox. There is **no live-screening decision** in this phase —
the OS/carrier already handled the ring — which is exactly why the build surface is small. This is
the feature gate that de-risks the whole effort.

### Phase 2+ (design only): capture-all

To actually *stop the interruption before it rings*, the options are:

- **Unconditional forwarding** — all calls divert to Vox Pop. Simple, carrier-supported, blunt.
- **Give out a Vox Pop number** — the user hands out a Vox Pop-owned number; their real number stays
  private. Clean model, but requires a number-adoption story.
- **Native OS screening** — Android `CallScreeningService` + `RoleManager` (and the default-dialer /
  default-contacts roles, which a greenfield CNG build makes possible). **iOS constraint to document
  loudly:** Call Directory only *labels/blocks*; it cannot intercept/reroute. This asymmetry is why
  capture-all is Android-led.

Capture-all is where the **allowlist becomes behavioral** (decides ring-through vs. async). We
document the trade-offs so we don't over-promise a uniform experience across platforms.

---

## 3. Architecture — greenfield Expo, hybrid data

### Greenfield rewrite

The current `apps/mobile/` is a thin HTTP client (Expo Router + React Query) with no local DB, no
device-contacts/calendar access, and stubbed `people`/`notifications` services. The phone+contacts
paradigm needs a local-first contacts core and native call modules, so we **rewrite greenfield** on
**Expo CNG / prebuild** (not Expo Go — native modules require it) and port only the pieces worth
keeping (audio/reply/recording — see § 10). Stack: Expo Router, **op-sqlite** (FTS5 + JSI speed),
Firebase phone auth (kept), `@tanstack/react-query` for server reads, `expo-contacts`,
`lucide-react-native`, theme tokens ported from `src/theme.ts`.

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
| **Screening rules / allowlist** | **core-api** (`ScreeningRuleRecord`) | cache | Telephony evaluates it server-side at call time. |
| **Inbox / voicemails** (replies + AI) | **core-api** + `functions` | cache | Already canonical, enriched async. |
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
  core-api).
- **`inbox_cache`** — local cache of voicemail/reply views + AI fields (canonical in core-api).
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

---

## 6. Screening — allowlist with time-boxed exceptions

"Who gets through" is an **allowlist**: known/trusted callers ring through; everyone else goes async.
Users need **temporary, self-expiring exceptions** — *"I'm waiting for a callback from Delta; let
this number through for the next hour."*

The data model is **already shipped** (`ScreeningRuleRecord`, owned by core-api — canonical
user-authored config, CRUD shipped ungated 2026-06-06):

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
- **Home for the durable data:** the **`apps/relationships/`** tier-2 service (built since the original
  design draft). The CRM fields (§ 5) live on its `PersonEnrichmentRecord`.

### The discovery directory (opt-in, hashed)

A Bluesky/Signal-style **`HMAC(e164) → uid` directory** of VoxPop users who have **opted in**, used
to resolve a host's address book against known accounts. Separating the two layers resolves the
privacy worry:

- **The directory** is the shared, sensitive set — store `HMAC-SHA256(e164, server-side pepper)`,
  **never plaintext at rest**. Owned by `apps/relationships`.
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

Detailed in [`people-enrichment-split.md`](./people-enrichment-split.md):

1. **Extend `PersonEnrichmentRecordSchema`** (`packages/shared/types/records.ts`) with
   `lifecycleStatus`, `relationshipScore`, `cadenceDays`, `lastInteractionTs`.
2. **Add a bulk list/delta endpoint** to `apps/relationships` (today only per-target GET/POST) for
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

- **Record:** a canonical `CallbackRequestRecord` owned by core-api; execution (outbound dialing,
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
  preserves **atomic type changes** across mobile ↔ core-api ↔ telephony ↔ identity. (The greenfield
  rewrite happens **in place** at `apps/mobile/` — new app, same workspace.)
- **Brand ≠ directory.** The new brand is a **client-config/presentation layer**: app name,
  `scheme`, deep-link domain in `app.json`; new Android package (+ iOS bundle ID later); store
  listings; possibly a distinct EAS project. It runs against the **same Firebase project, same
  core-api, same relationships service, same inbox data**. Do **not** rename `apps/mobile/` or the
  `@vox-pop/mobile` workspace for branding.

### Schema-placement rule (important)

Schemas that are part of the **public API contract** (request/response shapes core-api validates) go
in `packages/shared` — and therefore **mirror to the public core repo**. Keep purely
mobile-private/UI types (and the **local SQLite schema**) inside `apps/mobile`. Apply this
deliberately to the new contact-sync / discovery-directory request shapes and to the
`PersonEnrichmentRecord` field additions.

### When a repo split *would* be justified (document the trigger; don't do it now)

A hard brand divergence, an independent release cadence, or a deep native-platform fork. If that
happens, `@vox-pop/shared` is already mirrored publicly and can be consumed as a published package
instead of a workspace link.

### Hosting

- **The app itself:** no server hosting — EAS build → Play Store (Android-first) / App Store; FCM for
  push; a deep-link domain for `p/[handle]/...`.
- **Backend services it talks to (unchanged):** core-api (Firebase App Hosting, deploys from the
  public mirror), telephony (App Hosting, private tier-2), identity (App Hosting, private tier-2),
  functions (Cloud Functions).
- **New services this strategy implies:** callback scheduling lives in `apps/telephony/` + Cloud
  Tasks (§ 8); contact-sync resolution + discovery directory + identity-merge live in
  `apps/relationships/` (§ 7). A spam directory (§ 11) would be external/AT-Proto-hosted, not a core
  service.

---

## 10. Phased build plan + feature gates

Design captured here; code is a later round.

**Phase 0 — Greenfield skeleton + local-first contacts core**
- New Expo app (CNG/prebuild): expo-router, theme port, Firebase phone auth (kept), api-client +
  telephony-client ports.
- op-sqlite schema + FTS5 (§ 4); sync engine (outbox write-behind + pull/reconcile).
- `expo-contacts` import → local contacts; contact list + detail (the "contacts app").
- Lifecycle + Attic (main list hides archived; search includes it).

**Phase 1 — Call-killer core (port keepers + screening)**
- Port the audio/reply/inbox/recording pieces worth keeping: `AudioPlayer`, `PlaybackWaveform`,
  `AudioWaveform`, `RecordingFlow`, `ReplyListItem`, `InsightBadge`, `NotesField`, and the audio
  hooks (`useAudioPlayback`, `useAudioRecorder`).
- Missed-call forwarding setup (port `CallForwardingSetup` + `useCallForwarding`).
- Screening allowlist UI against `ScreeningRuleRecord` + time-boxed exceptions (§ 6).
- Inbox reframed as voicemail; relationship-score + cadence display.

**Phase 2 — Relationships-service work + contact sync** (the "maybe parts of identity" piece)
- Extend `PersonEnrichmentRecordSchema`; add the bulk list/delta endpoint; backend score
  computation (§ 7).
- Discovery directory: opt-in enrolment at phone verification, `importContacts` RPC, transient
  server-side HMAC matching → `tel:`/`uid:` aliases.

**Deferred / design-only (documented, not built):** Pruning Mode (swipe grooming), paste-to-contact,
calendar & call-history context-mining (wanted, but too much for MVP), capture-all (§ 2), scheduled
callbacks (§ 8), client-side-encrypted sync, blind-pairwise (Argon2id) discovery hardening, spam
directory (§ 11), iOS parity.

### Feature gates (see [`docs/feature-gates.md`](../docs/feature-gates.md))

Ship ungated; record the intended gates: **dedicated number**, **capture-all**, and **scheduled
callbacks** are the natural consumer paid features.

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

---

## 13. Open questions

- Brand name for the consumer app (intentionally not chosen here).
- Per-platform capture-all ceiling (iOS labeling-only vs. Android screening) — how uniform can the
  promise be?
- Sync conflict policy beyond LWW if multi-device contention ever shows up.
- Discovery-directory governance: how aggressively to surface "found on VoxPop," and the
  blind-pairwise migration timing.
- Spam directory: pursue at all, and if so under what governance?
