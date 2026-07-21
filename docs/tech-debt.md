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
| **#8b** | Enhancement rewiring (video + waveform) | ⛔ Blocked | Product decision on video-vs-Antiphony |
| **Drift #1** | `functions/` outside the adapter layer | ⛔ Blocked | Coupled to #8b — same files |
| **#4b** | New-prompt creation redesign | Deferred | It's a real design project |
| — | AT Protocol 3c (profile publishing) | Deferred | DPoP session-portability question |
| — | Prompts → Bluesky | **Untracked** | Needs a decision: rebuild or drop |
| — | `[doc-only]` tail | Parked | Named triggers; see § Deferred |

**#8 (reply AI scoring) closed 2026-07-21** — pipeline live and verified in prod,
moved to the archive. Everything now open is blocked on a decision, waiting on an
observation, or deliberately deferred; the one latent code bug is the
phone-replier drop in the Relationships tab (below), which is gated on the
unbuilt identity-hydration work.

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

Split out of #8 on 2026-07-20. Covers the two `functions/`-hosted enhancements
that are **not** part of the scoring pipeline: `functions/src/services/videoService.ts`,
`functions/src/callable/generateVideo.ts`, `functions/src/services/waveformService.ts`.

**Blocked on product/architecture, not engineering.** Whether video becomes a
split service with Antiphony has not been decided. Nothing in the 2026-07-19/20
Antiphony work changes this — enrichment going live and the webhook spec both
concern the audio→transcript path, which video doesn't use.

> **`waveform` may be a deletion, not a refactor.** Antiphony's `POST`/`PATCH
> /api/v1/posts` accept a `waveform` processing flag and the hydrated view carries
> `embed.waveform` + `embed.processing.waveform`. We compute waveforms ourselves in
> `waveformService.ts` (141 lines), which sits on Drift #1 awaiting adapter-ization.
> **If Antiphony's stage is equivalent, that file is deletable rather than
> refactorable** — resolving drift by deletion beats resolving it by abstraction.
> Check *before* any Drift #1 work on it; the BFF models `processing.waveform` as
> of 2026-07-20, so the comparison is cheap. The same question does **not** apply
> to `videoService.ts` — Antiphony has no video surface.

**Resolve together with Architecture Drift #1**, which covers adapter drift in the
same files. Doing them separately means touching `videoService.ts` twice.

### Prompts → Bluesky — untracked

Posting prompts to Bluesky **shipped** (Phase 4c MVP, PR #509) and was then
**deleted** — the `/api/v1/atproto/publish-prompt` route in F7 A2 pt.2, the
`profileRecordToLexicon` transformer with `packages/core` in E2. **Nothing tracks
bringing it back.** If it's still wanted it's a from-scratch rebuild against
Antiphony + the DPoP constraint (see AT Protocol 3c below), not a revert of #509.
**Needs a decision: rebuild, or drop it explicitly.**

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

### 3. Workspace packages consumed via stale built `dist/` — ✅ resolved 2026-07-21 — `[issue]`

**Drift:** `@antiphony/shared`, `@vox-pop/embed-ui`, `@vox-pop/design-tokens` are
consumed through their built `dist/` (their `main`/`types` point there), and those
dirs are gitignored. Editing a package's source did not update what downstream
sees until it's rebuilt.

**✅ The cheap half is in (2026-07-18).** Root `build:packages` (design-tokens →
shared → ui → embed-ui → hosted, in dependency order), hooked as `pretypecheck`
and `predev:stack`. So `npm run typecheck` and `npm run dev:stack` can no longer
read a stale `dist/`. Cost ~7.5s on those two commands; CI unaffected. Verified in
both directions — a probe export reproduced the documented phantom
`error TS2305` when the `dist` was made stale, and typechecked clean through the
hook. Also fixed: `packages/hosted/dist/` was never gitignored.

**✅ The live half is now in (2026-07-21) — Approach A.** The batch hook only
covered *startup*; editing a package's source **while `dev:stack` was already
running** still served the old `dist` until restart, because nothing watched. Now a
`watch` script on each of the five `dist/`-built packages (`tsc --watch` for the
four tsc packages, `tsup --watch` for `@antiphony/shared`'s dual build) runs under a
root `dev:packages` aggregator, wired as a fourth `concurrently` process in
`dev:stack`. Verified both watchers rebuild `dist/` on a real source change.

**Design write-up (approach chosen + the one caveat):**
[`specs/drafts/dx-tsconfig-path-mapping.md`](../specs/drafts/dx-tsconfig-path-mapping.md).
Approach B (source path-mapping) was rejected — it needs per-consumer bundler config
and can't naively map `@antiphony/shared`'s dual CJS/ESM `exports`.

> **One honest caveat, verified 2026-07-21.** `apps/web`/`apps/public` (`next dev`)
> pick up the refreshed `dist/` and HMR the browser — the primary win. The BFF
> (`tsx watch`) **ignores `node_modules` by default**, so it does *not* auto-restart
> on `@antiphony/shared`/`@vox-pop/hosted` changes — but the dist is now fresh, so a
> BFF restart picks up the new code with no manual `build:packages`. If that gap is
> ever felt, Approach B (or a BFF `tsx watch` include) is the follow-up.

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

### AT Proto: profile `rssFeedUrl` not yet wired for publishing — `[doc-only]`

Was a `TODO(profile-rssfeed)` in the deleted `packages/core/services/atproto-lexicon.ts`.
The code is gone but the **data-model consideration survives** for the 3c build:
`rssFeedUrl` lives on `OrganizationRecord`, not `UserRecord`, so whatever
orchestrator publishes the profile must load the user's primary org and merge the
feed URL before writing the record. Tracked here so 3c doesn't rediscover it.

---

## Deferred Features

### AT Protocol follow-up (3c) — `[issue]`

**Settled 2026-07-19: 3c is profile publishing, not post publishing.** The label
invites the opposite reading, and the numbering is a collision: **Phase 4c** was
*prompt* publishing (posting to a PDS); **3c** is one of the numbered follow-ups
to it — *"3c — Profile publishing."* The lexicons confirm it — 3c publishes via
`NSID.Profile` / `NSID.ActorProfile` (`packages/shared/nsid.ts:15,20`), both
mapping to the `users` collection; post publishing would go through
`NSID.AudioPost`, which 3c never touches. `specs/channels.md:251` describes it the
same way.

**All prompt-publishing scaffolding is gone from the tree** (route removed F7 A2
pt.2; transformer + `packages/core` deleted in E2; core-api retired as canonical
store). The surviving atproto surface is **login/identity only**. Nothing
publishes to a PDS today. The intent below holds; it is a **from-scratch build**.

Reply publishing is **blocked separately** — deferred until AT Protocol supports
private posts (replies carry private + premium AI output fields, so a public PDS
record would leak them; decided 2026-06-22).

A PDS record is a **non-canonical share artifact** (the canonical prompt lives in
Antiphony), which makes durable retry overkill — so **3d and 3e are dropped**. The
surviving work should land **inside the Channels IA** (`specs/channels.md`), whose
Phase-1 read-model already exists in the BFF (`GET /api/v1/users/me/channels`).

- **3c — Profile publishing (from scratch).** `profileRecordToLexicon` is gone; a
  replacement must be written against `@antiphony/shared`'s NSID map. **Open
  question before sizing — where the publish orchestrator lives.** Publishing needs
  the user's **DPoP-bound** session, and DPoP tokens can't be handed to another
  service; today only the apps/web atproto routes hold that session, so a BFF-side
  publish route can't simply restore it. Decide apps/web-orchestrated vs. a new BFF
  seam against that constraint — **don't assume the pre-Stream-4 apps/web mechanism
  ports.**
- **Publish-status UI (replaces 3d).** The real risk from a failed publish is a
  *silent* one. Persist a small publish state (`not-published` / `published` (store
  the `at://` URI) / `failed`) as app-layer enrichment on the prompt, surface it on
  the prompt and as the Bluesky channel's row status, and offer click-to-retry.
  Manual retry suffices — the publish is user-initiated and failures are either
  transient or terminal (token revoked → must reconnect, which a queue can't fix).

**Dropped 2026-06-22:** ~~3d background retry queue~~ (disproportionate; would
duplicate OAuth/DPoP machinery into the closed tier). ~~3e "publish all my prompts"
backfill~~ (only loss is deliberate resharing; revisit if it becomes a product ask).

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
