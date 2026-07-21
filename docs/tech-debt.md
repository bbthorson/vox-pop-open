---
status: active
last_validated: 2026-07-21
---

# Tech Debt and Architecture Drift

Living registry of code-theory drift, deferred migrations, and open design
questions. **This is the single source of truth for "what's left."** Update it
when items are resolved or newly discovered.

**Resolved items live in
[`docs/archive/tech-debt-resolved-2026H1.md`](archive/tech-debt-resolved-2026H1.md)**,
which carries an item-number index (#1, #3–#7, #9–#15, Drift #2/#4/#5/#6) so
code comments citing them still land somewhere useful. This file holds **only
open work**. Move things out when they close — the registry stopped being
readable once it hit 1,650 lines, 85% of which was archaeology.

## Triage tags

- **`[issue]`** — actionable backlog; a candidate for a tracked issue.
- **`[doc-only]`** — a recorded decision, an open design question, or a deferral
  gated on a product trigger ("when billing lands", "first request for
  cross-device merge"). Stays in this doc; do **not** open an issue until its
  trigger fires.

---

## What's open

| # | Item | State | What it actually needs |
|---|------|-------|------------------------|
| — | Relationships tab surfaces nothing | Explained — mostly expected | Nothing now; one latent phone-replier bug to fix before telephony |
| — | Telephony deploy | Not deployed | Cloud Run backend + base-URL config |
| — | XFF trusted-proxy hop count | Needs prod data | Read real XFF chains |
| **#8b** waveform | Delete redundant `waveformService.ts` | ✅ Unblocked | Antiphony returns `embed.waveform`; just delete + Drift #1 |
| **#8b** video | Video enhancement rewiring | ⛔ Blocked | Product decision on video-vs-Antiphony |
| **Drift #1** | `functions/` outside the adapter layer | ⛔ Blocked | Coupled to #8b video — same files |
| **#4b** | New-prompt creation redesign | Deferred | It's a real design project |
| — | AT Proto profile import at signup | Optional | One-time seed from Bluesky profile (3c publish dropped) |
| — | `[doc-only]` tail | Parked | Named triggers; see § Deferred |

**#8 (reply AI scoring) closed 2026-07-21** — pipeline live and verified in prod,
moved to the archive. Everything now open is blocked on a decision, waiting on an
observation, or deliberately deferred; the one latent code bug is the
phone-replier drop in the Relationships tab (below), which is gated on the
unbuilt identity-hydration work.

### Recommended order for a fresh session

The remainder splits by **what unblocks it** — most is waiting on a product
decision, not on engineering time. A cold session should work these in order:

1. **Decisions only the product owner can make (these gate the most).**
   - **Video / #8b video + Drift #1** — decide video-vs-Antiphony. (The *waveform*
     half is already resolved — see Tier 2.) This is now the **only** open product
     decision; AT Protocol publishing (prompts *and* profile/3c) is all dropped.
2. **Small, unblocked tasks (just do them, no decision needed).**
   - **Delete `waveformService.ts`** — Antiphony returns `embed.waveform` and the
     shared schema already carries it (confirmed 2026-07-21); the local computation
     is dead. Deletion also shrinks Drift #1. See § #8b.
   - **XFF hop count** — read the rate-limiter's `xff diagnostic` log line in prod,
     then port the 2-hop logic or document why apps/web differs. **Don't fix blind.**
3. **Launch track (own effort, gated on Twilio setup).**
   - **Telephony deploy** — `deploy-telephony.yml` + the
     `NEXT_PUBLIC_TELEPHONY_BASE_URL` landmine + Twilio secrets. Fix the
     **Relationships-tab Cause 2** (phone-replier drop) in the *same* effort — it's
     the same identity-hydration seam, not a standalone task.
4. **Parked — no action until a named trigger fires.** Everything under *Deferred
   by design / Migrations / Features* and the *Open Design Questions* table. Leave
   them; they're correctly deferred.

> Context for a cold start: the 2026-07-21 session also simplified the settings
> page (Bluesky-login / phone-2FA / Call-routing, PR #749) and recorded the
> channels model in `specs/channels.md` + the `settings-channels-simplification`
> memory. The **outbound = share button** decision there is what tips Prompts →
> Bluesky toward "drop."

---

## Relationships tab surfaces nothing — mostly expected, one latent bug — `[doc-only]` + `[issue]`

Recorded 2026-07-21 after the tab was observed empty. **Two causes; the first is
not a bug, the second is.** Don't chase the whole thing as one.

**Confirmed empty in prod:** the `people` collection has zero documents
(`firestore list people` → `{}`, 2026-07-21).

### Cause 1 — the projection is write-time-only with no backfill (expected)

The tab reads `GET /api/v1/people` (`people.ts`), which lists a **write-time
rollup** at `people/{ownerUid}/items/{personUid}` maintained by
`recordPersonReply` in `people-projection.ts`. That file documents "No backfill"
by design: the legacy content was nuked (F6), so the projection **starts empty
and only fills from replies written through the BFF after it deployed.**

Two things keep it empty today (both per the archived #8 backfill notes in
[`archive/tech-debt-resolved-2026H1.md`](archive/tech-debt-resolved-2026H1.md)):
- **All existing replies predate the projection.** The #8 backfill counted
  exactly **3 replies in the whole corpus**, all pre-cutover (that's why the
  transcription backfill had to reach for them). None flowed through
  `createReplyOrchestrated` after F5, so none were ever recorded.
- **Self-replies never count.** `recordAudienceReplyBestEffort` skips
  `ownerUid === authorUid` (answering your own prompt doesn't add you to your own
  audience). Of those 3 replies, **2 are self-replies**, so even a hypothetical
  backfill would yield at most one row.

**This resolves itself:** the tab fills from the first genuine (non-self) reply
created through the BFF. No action — it's the nuke-and-reseed posture working as
designed. If a backfill is ever wanted, it can't read Firestore (the reply docs
are gone — same lesson the #8 backfill learned); it would have to walk Antiphony
replies per creator and call `recordPersonReply`.

### Cause 2 — phone/lite repliers get silently dropped (latent `[issue]`)

`people.ts:66` drops any replier without a hydratable `users/{uid}` profile
(`if (!profile) return []`). Web repliers always have one, so this is invisible
today. But it collides head-on with the **unbuilt "replier identity hydration
(phone→authorId)"** item (the F4/F5 NEXT work): a phone/lite replier keyed by
phone number has **no `users` doc**, so when telephony launches, a genuine phone
reply would `recordPersonReply` a `personUid` that then hydrates to nothing and
**vanishes from the tab** — correct count written, zero rows shown, no error.
Same silent-drop shape as the config-absent bugs elsewhere in this doc.

Fix belongs with the identity-hydration build, not standalone: either synthesize
a minimal `ProfileView` for phone identities at the `people.ts` join (so a
phone-only contact renders with its number, matching `PersonListItem`'s existing
`isLiteUser` branch), or give phone repliers a real lightweight `users` doc at
resolve time. **Decide alongside the phone→authorId work** — don't patch the join
in isolation, or the two will disagree on what a phone identity is.

---

## Telephony — built, never deployed — `[issue]`

`apps/telephony/` is a complete hexagonal Hono deployable (adapters, middleware,
its own `system-auth`, tests) whose only upstream is the BFF. **It has no
deployed backend and no deploy workflow.** Twilio has not been set up yet, so
nothing is broken for users today — this is launch work, not an outage.

**Own backend confirmed correct (2026-07-20).** Three reasons, not just tidiness:
`/webhooks/sip` is a public unauthenticated Twilio-facing route and shouldn't
share a service with the authenticated app API; its latency profile is different
("the user is on the phone"); and it needs Twilio credentials the BFF shouldn't
hold.

**Deploy to Cloud Run, not App Hosting.** `apps/telephony/apphosting.yaml`
self-describes as a "mirror of `apps/core-api/apphosting.yaml`" — and core-api was
deleted in Stream 4 E2. The BFF already migrated App Hosting → Cloud Run.
Following the dead service's pattern would also re-adopt App Hosting's
base/override merge, which depends on an out-of-repo "Environment name" setting.
Telephony is the same shape as the BFF (Hono + esbuild), so `deploy-telephony.yml`
is close to a copy of `deploy-bff.yml`.

### Launch checklist

- [ ] `deploy-telephony.yml` → Cloud Run; retire `apps/telephony/apphosting.yaml`
- [ ] **`NEXT_PUBLIC_TELEPHONY_BASE_URL` into `apphosting.web.yaml`** — it is in
      neither `apphosting.yaml` nor `apphosting.web.yaml` today, and
      `client.ts:73` **falls back to same-origin when unset**. `CallForwardingSetup.tsx:48`
      would then call `https://inbox.voxpop.audio/users/me/call-forwarding`, which
      isn't a Next.js route (apps/web serves only `auth`, `atproto`, `csp-report`)
      → a silent 404. Same failure shape as #9/#12: correct code, absent config,
      no error anyone sees. **This will bite on launch day if not fixed first.**
- [ ] Twilio secrets in Secret Manager (`TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`,
      `TWILIO_PHONE_NUMBER`)
- [ ] Point Twilio webhooks at the new backend
- [ ] Verify call forwarding end-to-end from Settings

Note `ConnectorTypeSchema` is `z.ZodEnum<["telephony"]>` — telephony is the *only*
connector type, so the BFF's whole connector control plane is currently serving
one connector whose service isn't reachable.

---

## Needs observation before it can be sized

### apps/web and the BFF disagree on the trusted-proxy hop count

Found during the #5 review (2026-07-16); **not fixed**, needs production data.

`apps/vox-pop-api/src/lib/client-ip.ts` reads the entry **2** hops in from the
right (`TRUSTED_PROXY_HOPS`), because the June 2026 H5 investigation measured the
App Hosting chain as `<client>, <GCLB>, <GFE>` and found a 1-hop read bucketed
every request on the stable GCLB IP. `packages/web-api/rate-limit.ts` still takes
the **rightmost** entry — the 1-hop read H5 identified as wrong.

If apps/web sits behind that topology, its same-origin routes (`auth/session`,
`atproto/*`, `csp-report`) share **one** bucket keyed on a Google infra IP, making
`auth` (5/min) effectively global. That should be loudly broken and hasn't been
reported — so either these routes see a different chain, or low volume is masking
it. **Resolve by reading real XFF chains** (the rate-limiter's `xff diagnostic`
log line is the detector), then either port the hop logic or document why apps/web
legitimately differs. **Do not "fix" it blind** — changing the offset changes
bucketing for auth routes.

---

## Blocked on a product decision

### #8b — Enhancement rewiring: video + waveform — `[issue]`

Split out of #8 on 2026-07-20. Covers the `functions/`-hosted enhancements that
are **not** part of the scoring pipeline. **2026-07-21 the two halves diverged:**

**Waveform → confirmed DELETION (unblocked, actionable now).** Antiphony's
hydrated view returns `embed.waveform` as a `number[]` (verified 2026-07-21
against the live contract: `embed.waveform: [ … ]` + `embed.processing.waveform`),
and **our own shared schema already carries it** —
`packages/shared/types/audio.ts:65` models `waveform: z.array(z.number().int().min(0).max(100))`
on the view. So the platform computes and returns the waveform and the BFF already
surfaces it; the local computation in `functions/src/services/waveformService.ts`
(141 lines) is redundant. **Delete it** rather than adapter-izing it — which also
removes it from Drift #1. Anything that needs waveform data (e.g. a future
waveform→video renderer for Bluesky sharing) reads `embed.waveform` off the
composed view.

**Video → still BLOCKED on product/architecture.** `functions/src/services/videoService.ts`
+ `functions/src/callable/generateVideo.ts`. Whether video becomes a split service
with Antiphony is undecided, and **Antiphony has no video surface** — it computes
waveforms, not video. The waveform→video generation discussed for Bluesky sharing
(Bluesky takes video, not audio) is a candidate *new* app-tier service consuming
`embed.waveform`; it is **not launch-blocking**. Nothing in the 2026-07-19/20
Antiphony work changes the video question.

**Sequencing:** do the waveform deletion with Drift #1 (same files); leave
`videoService.ts` untouched until the video decision, so it isn't touched twice.

---

## Architecture Drift (Code ≠ Theory)

### 1. Direct Firebase imports in `functions/` outside the adapter layer (blocked) — `[issue]`

**Scope:** `functions/`-only. The architecturally load-bearing layers are clean
and stay clean — `packages/shared` is Firebase-free, and the BFF keeps all
Firebase wiring in `adapters/outbound/firebase/`.

**Files (verified 2026-06-22):** `functions/src/utils/storage.ts`,
`functions/src/triggers/*` (`organizations.ts`, `prompts.ts`, `replies.ts`),
`functions/src/services/*` (`waveformService.ts`, `aiService.ts`,
`voiceIsolationService.ts`, `replyEnrichmentDualWrite.ts`, `videoService.ts`),
`functions/src/callable/generateVideo.ts`. (`functions/src/admin.ts` is the
legitimate Admin SDK init — expected, not drift.)

**Drift:** direct Firebase imports / external-API coupling that should sit behind
outbound adapter interfaces. **Blocked** on service-to-service DI; `functions/`
was never adapter-ized. Lowest priority of the open drift items — closed-source
tier-2 surface, not on the open-core boundary.

> **Check for deletion before refactoring** — see the `waveform` note under #8b.
> Confirm what Antiphony actually emits before spending adapter work on
> `waveformService.ts` or any local denoise/trim path.

---

## Deferred by design

### #4b — New-prompt creation redesign

Replace the pulsating rectangular card with the same dot-recorder UX the replier
sees on the prompt page (record dot up top, then title + description), so creating
a prompt feels like building the prompt page. Single-button (no two-button reply
split). Then a **third step: distribute** — surface the shareable URL after
creation. That distribute view is wanted in **two** places (post-creation and the
dashboard prompt share action), so build it **once** as a shared component.

Sized as a real redesign; do not squeeze it into a punch-list session.

> Unblocks a known limitation from #3: on `/prompts/new` the `DotMark` is only
> 80px — exactly the size of the opaque record button covering it — so the
> `CaptureSweep` recording indicator is occluded there until this resizes the dot.

---

## Deferred Migrations

### People enrichment split — `[doc-only]`

**Spec:** `specs/archive/people-enrichment-split.md`. Design complete;
implementation deferred until `apps/relationships/` is on the near-term roadmap.

**Trigger:** first request for cross-device person-identity merging, or "mark @bob
and +1234 as the same person."

### Mobile CRM/`people` + phone-OTP sharing — superseded by the rebuild — `[doc-only]`

The Expo app (`apps/mobile`) was removed 2026-06, so the entries formerly here no
longer point at code that exists. Both are subsumed by the greenfield rebuild
([`specs/future/mobile-app.md`](../specs/future/mobile-app.md) § 3, § 5, § 7),
which owns contacts/CRM via an op-sqlite local mirror synced against
`apps/relationships/` and designs auth fresh rather than sharing web components.

**One carry-over for when the rebuild starts:** lift the pure `formatPhone` /
`formatPhoneDisplay` helpers (`apps/web/src/lib/phone-format.ts`) into a
`packages/*` module so web and a future native client can share them — the only
realistically shareable auth piece.

---

## Deferred Features

### AT Protocol profile — DROPPED publish-out; optional import-in — `[doc-only]`

**3c (profile *publishing*) is DROPPED (2026-07-21, product owner) — the direction
is reversed.** 3c would have *pushed* our profile out to the user's PDS (write
`NSID.Profile`/`NSID.ActorProfile`). That's unnecessary: **the user authenticates
*with* their AT Protocol identity**, so their PDS profile already exists and is
canonical *there* — mirroring our copy back onto it adds nothing and drags in the
whole DPoP-session-portability problem for no benefit. With prompt publishing also
dropped and reply publishing blocked (below), **nothing publishes to a PDS, by
design.** No code exists to remove (all publishing scaffolding was deleted in
Stream 4 E2).

**The useful direction is the opposite: a one-time profile *import* at sign-up.**
*Optional, not committed — sized here so it isn't rediscovered as a publish task.*
On first sign-in/sign-up, pull the user's existing Bluesky profile
(`displayName`, `avatar`, `description`→bio) and **seed** their empty Vox Pop
profile fields, so onboarding starts pre-filled instead of blank.

- **Net-new + small.** Sign-in today stores only `{ handle, did }`
  (`system-bluesky-identity.ts`); it fetches no profile fields. The import would
  add one `app.bsky.actor.getProfile`-style read against the DID at signup.
- **One-shot seed, NOT sync (decided).** Copy only into *empty* fields, once, at
  account creation. We do **not** keep the two in sync — after signup the Vox Pop
  profile is the user's to edit freely; later Bluesky edits don't propagate.
- **Natural home:** the onboarding / first-sign-in path (near where the user doc is
  created and `setBlueskyIdentity` runs), not settings.
- **No DPoP blocker.** A public profile read doesn't need the write-capable
  DPoP-bound session that publishing did — the crux that stalled 3c doesn't apply.

Reply publishing stays **blocked separately** — deferred until AT Protocol supports
private posts (replies carry private + premium AI fields a public PDS record would
leak; decided 2026-06-22). **3d/3e (publish retry queue, publish-all backfill) are
moot** now that there's no publish path at all.

### Org tier billing reconciliation — `[doc-only]`

> **On hold 2026-07-20 (product owner)** — billing and organizations are both
> parked. Nothing to do here until that changes.

New orgs are created with `tier: 'business'` hardcoded (`packages/hosted/services/organizations.ts`;
schema default also `business`). Deliberate — `business` is the entry-level paid
org tier in the two-track model. But `POST /api/v1/organizations` is ungated and
there is **no Stripe wiring**, so a new org lands at `business` with no
`stripeCustomerId`/`subscriptionStatus` — it *looks* paid but isn't. Org `tier` is
read nowhere that enforces anything today, so current impact is zero.

**When billing lands:** there's no signal distinguishing orgs that actually paid
from orgs that defaulted to `business` at creation. Reconcile then — e.g. treat
`business` without an active `subscriptionStatus` as unpaid, or backfill a
`free`/grandfathered state. Tie to the future `apps/billing/` service and the
org-creation gate in `docs/feature-gates.md`.

### Passkeys — `[doc-only]`

**Spec:** `specs/drafts/auth-passkeys.md` — design re-derived against the
`AuthPort` (passkey sign-in as a `{ method: 'passkey' }` `SignInOptions` variant;
registration as a Settings-scoped helper). No code lands until product asks.

### Upload scanning (ClamAV) — `[doc-only]`

**Spec:** `specs/future/upload-scanning.md`. Recommended approach documented. Not
urgent for beta.

### Embed widget carve-out (Phases 2–4) — `[doc-only]`

**Spec:** `specs/drafts/embed-widget-carve-out.md` — Phase 1 shipped
(`apps/embed/` + `packages/embed-ui/` exist); Phases 2–4 deferred.

### Loading paradigm shift (SWR-style mutations) — `[doc-only]`

The SSR-heavy read paradigm — `(focus)/settings/page.tsx`,
`(dashboard)/dashboard/page.tsx`, `(dashboard)/layout.tsx`, the onboard page, and
the public profile / prompt pages — does an `await serverProxy.*` on every
navigation (cold loads do 1–N round-trips) and a full-layout `router.refresh()` on
every save. Three improvements, deferred — bigger than one PR:

- Replace `router.refresh()` with granular SWR-style mutations on the changed key.
- Move heavy reads (orgs list, user profile) to client-side `useSWR` with a
  server-passed initial hydration value.
- Optimistic updates on form saves with rollback on failure.

**Only worth doing if cold-load latency becomes a measured pain.**

---

## Open Design Questions — `[doc-only]`

Decisions needed before implementation can start. Record the decision here when
made; don't open an issue.

| # | Question | Where it lives |
|---|----------|---------------|
| 1 | **Read-path latency** — Two Firestore reads per record (canonical + enrichment). Worth measuring before optimizing. | `specs/data-separation.md` § 13 |
| 2 | **Identity-merge deployable threshold** — When does `apps/relationships/` earn its own service vs. staying in apps/web? | `specs/data-separation.md` § 13 |
| 3 | **Embed widget Phase 2–4** — Snippet generator, OAuth popup, AT Proto sign-in. When do these get prioritized? | `specs/drafts/embed-widget-carve-out.md` |
| 4 | **API gateway** — Programmatic POST access: direct on the BFF or build `apps/api-gateway/`? | `specs/data-separation.md` § 13 |
| 5 | **Partial enrichment failure** — Serve `partial-with-null` or `500` when a tier-2 enrichment read fails? | `specs/data-separation.md` § 13 |
| 6 | **Auth adapter swap mid-session** — Can the adapter change while a session is live? | `specs/auth-architecture.md` § Future Work |
| 7 | **Route consolidation** — Move `/settings` + `/prompts/new` from `(focus)` into `/dashboard/*`? Semantically cleaner, BUT any shift MUST preserve the 2026-06-04 hard auth boundary (heavy Firebase SDK off anonymous routes) — see Recorded decisions. Don't move `/onboard` (pre-auth route). | this doc + `docs/README.md` |
| 8 | **Schema distribution + model-ownership enforcement** — How should the canonical data model reach each consumer, and how do we enforce that only the platform authors it? | this doc; `specs/data-separation.md` |

> **#8 detail — shared package vs generated-from-OpenAPI.** The runtime split is
> done (`apps/web` is a pure HTTP client and cannot write canonical data) and
> schema *authorship* is effectively platform-owned — `apps/web` consumes
> `@antiphony/shared` almost entirely as type-only View imports and never defines
> `*RecordSchema` or the request `api-codecs`. The open decisions are about
> **enforcement** and **distribution channel**, not runtime separation:
>
> - **(a) shared workspace package (today).** Ergonomic, zero overhead, but couples
>   the consumer to the monorepo. Right for in-repo consumers.
> - **(b) published OpenAPI contract.** Consumers generate a client from
>   `openapi.json` — how a third-party app would consume it. The true "completely
>   separate" end-state; cost is a codegen pipeline + loss of View-type ergonomics.
> - **Enforcement gap.** `packages/shared` is a workspace shared by the BFF, web,
>   and functions, so "a client edits the canonical model" is prevented by
>   **convention**, not a wall.
>
> **Leaning (not decided):** keep (a) for in-repo consumers; treat `openapi.json` as
> the versioned contract at the repo boundary; add a `CODEOWNERS`/lint guardrail on
> `packages/shared/types/records.ts` + `api-codecs.ts`. Lock + version the model
> pre-beta. Revisit full generated-client decoupling for `apps/web` only if it
> leaves the monorepo.

### Recorded decisions

- **Prompts → Bluesky publishing: DROPPED (2026-07-21, product owner).** Posting
  prompts to a PDS shipped as the Phase 4c MVP (PR #509) and was deleted in
  Stream 4 (route in F7 A2 pt.2; `profileRecordToLexicon` + `packages/core` in E2).
  It will **not** be rebuilt. Prompt distribution is a per-prompt **share button /
  URL** (the outbound-channel decision from the settings-simplification session —
  see `specs/channels.md` + the `settings-channels-simplification` memory), so a
  PDS *prompt* record adds nothing over sharing the canonical link. Confirmed no
  residual code (`grep publish-prompt` → nothing). **No AT Protocol publishing of
  any kind is planned** — profile publishing (3c) was dropped the same day (the
  direction reversed to an optional profile *import*, see § Deferred Features), and
  reply publishing stays blocked on private-post support. Nothing writes to a PDS.

- **Keep the `(focus)` route group (2026-06-04).** Investigated whether `(focus)`
  (`/prompts/new`, `/settings`, `/onboard`) hurts navigation performance. It does
  **not**: the persistent `AppLayout` shell stays mounted across dashboard ↔ focus
  nav, and the React Query cache + auth state survive (QueryClient lives at the
  root in `ClientProviders`; the Firebase adapter is a module singleton, so the
  per-group `AuthenticatedProviders` remount doesn't reset auth). The group exists
  deliberately to fix an auth-boundary mismatch (PR #397) and to keep the Firebase
  SDK off anonymous routes. **Verdict: no structural change.**

- **Push notifications work (2026-07-20).** The long-running "#2 — push
  notifications won't enable in the inbox app" investigation is **closed —
  enablement was tested working on `inbox.voxpop.audio`.** Three suspects were
  ruled out along the way (secret binding, `sw.js` serving an empty Firebase
  config, the secret's value — all verified against production build artifacts);
  the surviving origin theory was that service-worker registrations, permission
  grants, and FCM tokens are **all origin-scoped** and don't travel between the
  three domains this backend serves, so moved users needed re-prompting. Consistent
  with it now working. **Don't re-derive the ruled-out suspects** — the full
  elimination record is in the archive.
