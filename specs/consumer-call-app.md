# Spec: Consumer Call App — turning calls into async voice

> **Status (2026-06):** Strategy + design. The Phase-1 build slice (missed-call rewrite +
> allowlist data model) is scoped here and ready to greenlight; the callback-scheduling and
> capture-all subsystems are **design only** for now. Supersedes the thin "Consumer Voicemail
> Replacement" stub in [`docs/roadmap.md`](../docs/roadmap.md).

## 1. Thesis

The phone call is the most disruptive notification we tolerate. People silence and aggressively
screen calls, yet keep the "anyone can call anytime" UX alive **only** because, occasionally, a
call genuinely needs to get through. The product goal is to **turn most calls into async voice
messages** — voice messaging is beloved and exploding globally (e.g. China) — while giving people a
**trustworthy escape hatch** so they believe an urgent call can still happen, *without
inconveniencing the receiver*.

Vox Pop pivoted to podcast producers because they have a tangible B2B audio-capture use case. That
remains the right call for the **web** product. The **mobile** app is where the original consumer
dream lives.

## 2. Positioning — two products, one backend

| | Surface | Audience | Primary job |
|---|---|---|---|
| **Web** (`apps/web`) | Dashboard + public pages | Businesses, podcasters, creators | Capture & manage audience audio |
| **Mobile** (`apps/mobile`) | iOS / Android app | Individuals / consumers | Replace the disruptive phone call with async voice |

These are **two products on shared infrastructure**, not a backend fork. Mobile reuses the existing
telephony door, reply pipeline, inbox, and account model. The mobile product is intended to ship
under its **own brand name** (TBD — see § 8); the brand is a presentation/config layer, not a code
reorganization.

## 3. What we reuse (no rebuild)

The consumer flow is mostly assembly of parts that already ship:

- **Telephony door** — `apps/telephony/` Twilio SIP/IVR service. A call → IVR greet/menu/record →
  `ReplyRecord` via `POST /api/v1/system/replies`. (`ivr-service.ts`, `webhooks-sip.ts`,
  `forwarding.ts`)
- **Call forwarding, two tiers** — `CallForwardingConfigSchema` in
  [`packages/shared/types/records.ts`]; **free** (shared number via `ForwardedFrom`) and **paid
  dedicated number** (~$1.15/mo). Mobile setup wizard already exists:
  `apps/mobile/src/components/CallForwardingSetup.tsx` + `useCallForwarding.ts`.
- **Reply pipeline + inbox** — recordings become replies; the mobile inbox already renders them with
  transcription, AI insight, and playback.
- **Async enrichment** — `functions/` triggers transcription/summarization on new replies.
- **Account model** — `UserRecord.tier`, `OrganizationRecord` (not central to the consumer app, but
  available).

**New surface** (this spec): consumer onboarding framing, the **allowlist + time-boxed exceptions**
model, **contact sync**, and the **callback-scheduling** escape hatch (the last is design-only,
detailed in [`callback-scheduling.md`](./callback-scheduling.md)).

## 4. Capture model — phased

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

- **Unconditional forwarding** — all calls divert to Vox Pop. Simple, carrier-supported, but blunt
  (nothing rings through without our logic).
- **Give out a Vox Pop number** — the user hands out a Vox Pop-owned number as their public number;
  their real number stays private. Clean model, but requires a number-porting/adoption story.
- **Native OS screening** — CallKit Call Directory (iOS) / `CallScreeningService` &
  `RoleManager` (Android). **Constraint to document loudly:** iOS cannot silently intercept or
  reroute arbitrary inbound calls; Call Directory only *labels/blocks*. Android is more permissive.
  This asymmetry shapes what "capture-all" can mean per platform.

Capture-all is where the **allowlist becomes behavioral** (decides ring-through vs. async). We
document the trade-offs here so we don't over-promise a uniform experience across platforms.

## 5. Screening — allowlist with time-boxed exceptions

"Who gets through" is an **allowlist**: known/trusted callers ring through; everyone else goes async.
Critically, users need **temporary, self-expiring exceptions** — *"I'm waiting for a callback from
Delta; let this number through for the next hour."*

### Data model (build the storage in Phase 1; wire behavior at capture-all)

A new record, owned by core-api (canonical — it's user-authored config, not derived/enriched), e.g.
at `users/{uid}/private_data/screening` or a `screening_rules` subcollection:

```typescript
// packages/shared/types/records.ts (new)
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

Notes:
- **Time-boxed exceptions** are just an `allow` rule with `expiresAt` set. Expiry is enforced at
  read/evaluation time (and a cheap TTL sweep); no scheduler needed for the *rule* itself.
- A callback that gets scheduled (see § 7) can **auto-insert** a time-boxed `allow` rule for the
  caller around the agreed time — so the bridged call rings through.
- Under Phase-1 missed-call-only capture, these rules are **informational/foundational** — stored
  and editable, but not yet gating ring-through (the carrier already decided). They become
  behavioral when capture-all lands.

## 6. Contact sync

Contact sync exists to **seed and resolve the allowlist** — your address book is the natural source
of "people I trust to ring through" — and to put names on inbound voicemails.

- **Import** the device address book (with explicit consent) and resolve numbers against the user's
  existing repliers and screening rules.
- **Privacy posture:** prefer **on-device normalization + hashing**; upload only what's needed to
  match. Treat raw contact PII as never-canonical. This mirrors the existing decision to keep
  replier phone numbers in Firebase Auth, not Firestore records.
- **Home for the data:** the contact directory + identity-merge belongs in the designed-but-unbuilt
  **`apps/identity/`** tier-2 service, per [`people-enrichment-split.md`](./people-enrichment-split.md)
  § 5 and [`data-separation.md`](./data-separation.md) § 8. Until that service exists, Phase-1
  allowlist entries can be created manually / from inbound callers without bulk import.
- **Proposed RPCs** (align with the people-lexicon naming in `people-enrichment-split.md`):
  `importContacts` (upload normalized/hashed book → resolve), `mergeContacts`, `removeData`.

## 7. The escape hatch — scheduled callbacks (design only)

The feature that makes the whole thesis trustworthy: a caller who reaches the async system can
**propose a time** to actually talk; the receiver accepts; Vox Pop does the legwork so the receiver
is never the one waiting or dialing.

Flow (full design in [`callback-scheduling.md`](./callback-scheduling.md)):

1. A calls B; B has routed calls to Vox Pop.
2. Vox Pop offers A: leave a voicemail, and/or request a callback time.
3. B receives the async message and can **accept** the proposed time.
4. At the agreed time, Vox Pop calls **A**, confirms they're ready, then **bridges B** — B is never
   inconvenienced. Cancellation notifies A.

No implementation this round.

## 8. Where the mobile app lives — codebase & hosting

The "separate brand" framing tempts a premature repo split. It shouldn't happen yet.

### Codebase

- **Stays in the private monorepo at `apps/mobile/`.** Root workspaces are `apps/*` / `packages/*` /
  `functions`; mobile is `@vox-pop/mobile` consuming `@vox-pop/shared` via a workspace `*` dep.
- It is **closed-source and not part of the public carve-out** (the 7 mirrored prefixes) — resolved
  2026-04-23, see [`mobile-app.md`](./mobile-app.md) § Source Status and
  [`decoupling-migration.md`](./decoupling-migration.md) § End State / Open Questions. Staying
  in-repo preserves **atomic type changes** across mobile ↔ core-api ↔ telephony.
- **Brand ≠ directory.** The new brand is a **client-config/presentation layer**: app name,
  `scheme`, deep-link domain in `app.json`; new iOS bundle ID + Android package; store listings;
  possibly a distinct EAS project. It runs against the **same Firebase project, same core-api, same
  inbox data**. Do **not** rename the `apps/mobile/` directory or the `@vox-pop/mobile` workspace for
  branding.

### Schema-placement rule (important)

Schemas that are part of the **public API contract** (request/response shapes core-api validates) go
in `packages/shared` — and therefore **mirror to the public core repo**. Keep purely
mobile-private/UI types inside `apps/mobile`. Apply this deliberately to the new `ScreeningRule`,
`CallbackRequest`, and contact-sync schemas so we neither (a) publish consumer-product internals by
accident, nor (b) strand a shared contract in the private app.

### When a repo split *would* be justified (document the trigger; don't do it now)

The **Kotlin-native-voicemail rearchitecture** (native modules + separate build), a hard brand
divergence, or an independent release cadence. If that happens, `@vox-pop/shared` is already mirrored
publicly and can be consumed as a published package instead of a workspace link.

### Hosting

- **The app itself:** no server hosting — EAS build pipeline → App Store / Play Store; FCM for push;
  a deep-link domain for `p/[handle]/...`.
- **Backend services it talks to (unchanged):** core-api (Firebase App Hosting, deploys from the
  public mirror), telephony (Firebase App Hosting, private tier-2), functions (Cloud Functions).
- **New services this strategy implies:**
  - **Callback scheduling** — outbound calling + conference bridging belongs in **`apps/telephony/`**
    (it already owns the Twilio adapter and outbound verify-calls); the time-firing queue (Cloud
    Tasks) is enqueued by core-api/functions. See [`callback-scheduling.md`](./callback-scheduling.md).
  - **Contact sync + allowlist resolution + identity-merge** — the **`apps/identity/`** tier-2
    service, hosted on App Hosting like the others.
  - **Spam directory** (§ 9, if pursued) — likely external / AT-Proto-hosted, not a core service.

## 9. Spam directory — exploratory (research, not committed)

A long-shot idea: an **open directory of spam numbers**, potentially on AT Protocol, so the screening
layer can auto-route known spam to async (or block) without each user reinventing the wheel.

**Lead with the risk, because this is dangerous if done naively:**

- **Defamation / reputation** — labeling a real number "spam" can harm a legitimate business.
- **Poisoning** — an open, writable directory invites coordinated false reports.
- **False positives** — wrongly screened calls erode the core trust promise.
- **Privacy** — a public ledger of "who is a spammer" is a surveillance surface.

**Guardrails if we ever build it:** community/aggregate **signals** rather than unilateral labels;
**confidence thresholds** before any auto-action; a clear **appeal/removal** path; never publish
raw reporter identity; default to *suggest*, not *block*. Hosting (a PDS / external index) is **out
of scope** here — this is research.

## 10. North star (framing only, years out)

Long-term, this could become infrastructure a **telecom provider** adopts to sunset legacy voicemail
/ voice infrastructure — async-first calling as a carrier feature. Non-actionable now; recorded so
the near-term design doesn't foreclose it.

## 11. Phase-1 build slice (ready to greenlight)

Small, because the pipeline exists:

1. **Consumer onboarding** in mobile — reframe around "stop interruptions," walk the user through
   **missed-call** forwarding (reuse `CallForwardingSetup`) + permissions.
2. **Allowlist data model + minimal UI** — `ScreeningRuleRecord` (§ 5) in `packages/shared`,
   core-api CRUD endpoints, a mobile screen to add/remove rules and time-boxed exceptions. **Storage
   + UX ship now; ring-through behavior deferred to capture-all.**
3. **Inbox framing for async voicemail** — reuse existing reply/inbox views; copy/empty-states
   tuned for "voicemail," not "audience replies."
4. Reuse telephony, IVR, reply creation, push notifications **as-is.**

### Feature gates (see [`docs/feature-gates.md`](../docs/feature-gates.md))

Ship ungated; record the intended gates: **dedicated number**, **capture-all**, and **scheduled
callbacks** are the natural consumer paid features.

## 12. Decision log

- **2026-06:** Mobile = consumer call-killer, separate brand, shared backend; web stays the business
  surface.
- **2026-06:** Phase-1 gate = rewrite *missed* calls only (reuse conditional forwarding).
- **2026-06:** Screening = allowlist + time-boxed exceptions; build the data model now, wire behavior
  at capture-all.
- **2026-06:** Callback scheduling and capture-all are design-only this round.
- **2026-06:** Spam directory is research-only, risk-first.
- **2026-06:** Mobile stays in `apps/mobile/` (private monorepo); brand is a config layer, not a move.

## 13. Open questions

- Brand name for the consumer app (intentionally not chosen here).
- Per-platform capture-all ceiling (iOS labeling-only vs. Android screening) — how uniform can the
  promise be?
- Does contact sync wait for `apps/identity/` to exist, or get a thin interim home?
- Spam directory: pursue at all, and if so under what governance?
