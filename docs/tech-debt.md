---
status: active
last_validated: 2026-07-20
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
| **#8** | Reply AI scoring pipeline | ✅ Code complete | **4 ops steps**: scheduler job, `GEMINI_API_KEY`, index deploy, backfill |
| — | Telephony deploy | Not deployed | Cloud Run backend + base-URL config |
| — | XFF trusted-proxy hop count | Needs prod data | Read real XFF chains |
| **#8b** | Enhancement rewiring (video + waveform) | ⛔ Blocked | Product decision on video-vs-Antiphony |
| **Drift #1** | `functions/` outside the adapter layer | ⛔ Blocked | Coupled to #8b — same files |
| **#4b** | New-prompt creation redesign | Deferred | It's a real design project |
| — | AT Protocol 3c (profile publishing) | Deferred | DPoP session-portability question |
| — | Prompts → Bluesky | **Untracked** | Needs a decision: rebuild or drop |
| — | `[doc-only]` tail | Parked | Named triggers; see § Deferred |

**Priority: #8.** Everything else is either blocked on a decision, waiting
on an observation, or deliberately deferred.

---

## #8 — Reply AI scoring pipeline — `[issue]`

Sentiment / energy / engagement / `aiSummary` for replies. **The pipeline exists
end to end; the trigger that catches stragglers does not, so almost nothing gets
scored in practice.**

### What's built (2026-07-20)

| | |
|---|---|
| `packages/shared/types/audio.ts` | `ProcessingStateSchema` — `processing` on the embed view |
| `reply-creation.ts` | sends `processing: { transcribe: true }` on create |
| `lib/reply-enrichment.ts` | `runReplyEnrichment(postId)` — the whole job, as a function of a post id |
| `lib/reply-scorer.ts` | Gemini text→scores, injection hardening ported from `functions/src/services/aiService.ts` |
| `enrichment-queue.ts` | no longer a no-op: marks `aiStatus: 'pending'`, takes one optimistic shot |

13 tests; full BFF suite green, typecheck + lint clean.

**A blocker in our own code, found while building:** `AudioEmbedViewSchema`
didn't model `processing` at all. Zod strips unknown keys, so the BFF was
**silently discarding stage state at its own boundary** — nothing downstream
could distinguish "transcript not requested" from "still pending". The pull path
was unbuildable until this was fixed, and no amount of Antiphony-side progress
would have revealed it.

**Decisions taken while building:**
- **Scored `text`, not `segments`** — the beta-sized choice.
- **Transcription is NOT copied into the enrichment record.** That slot stays the
  fallback for when Antiphony transcription is off; `composeReplyViews` reads
  Antiphony-first, so a copy would be a second source that goes stale whenever a
  stage re-runs.
- **Scoring lives in the BFF, not `functions/`.** Text-in/text-out — it never
  touches audio bytes, so the "audio storage + signing ownership" question
  (`specs/archive/stream4-forward-plan.md`) does **not** gate this item.
- **`enrichAudio` in `functions/` deliberately NOT ported.** It bundles
  transcription *and* scoring against audio; reusing it would pay for
  transcription twice and produce two divergent transcripts per recording.
- **Failure posture: transient errors never write a terminal status.** A Gemini
  outage leaves the record `pending` for the sweep to retry. Only Antiphony's own
  `failed`/`skipped` writes a dead end.

### ✅ The sweep is built (2026-07-20)

The infra question resolved to **Cloud Scheduler → an authenticated BFF
`/system/*` route**, which needed no new architectural concept: the BFF is
**Cloud Run** (`deploy-bff.yml` + root `Dockerfile`), `requireSystemAuth()` +
`SYSTEM_AUTH_TOKEN` already fronts a dozen `/system/*` routes, and the query
target already existed. A scheduled Cloud Function would have put the trigger in
`functions/` while the logic lives in the BFF, dragging in Drift #1.

| | |
|---|---|
| `lib/enrichment-sweep.ts` (new) | `runEnrichmentSweep()` — batched, bounded-concurrency pass over the pending queue |
| `rest/system-enrichment.ts` (new) | `POST /api/v1/system/enrichment/sweep`, system-auth |
| `ReplyAppEnrichmentRecord.aiAttemptedAt` | new field — the sweep's fair-ordering key |
| port + service + Firebase binding | `listByAiStatus(status, limit)`, ordered `aiAttemptedAt` ASC |
| `firestore.indexes.json` | composite index `(aiStatus ASC, aiAttemptedAt ASC)` |
| `antiphony-client.ts` | `PATCH` added to the method union (for the backfill) |
| `scripts/backfill-reply-transcription.ts` (new) | the backfill job |

Full BFF suite **517 green**, typecheck + lint clean.

> **The starvation trap, worth not re-introducing.** The obvious query —
> `where('aiStatus','==','pending').limit(100)` — returns docs in **id order**, so
> every pass claims the same first 100. One reply stuck at `pending` (a
> transcription that never settles) would starve every reply behind it,
> permanently and silently. The queue is therefore ordered by `aiAttemptedAt`
> ascending, and `runReplyEnrichment` stamps that field **before** doing any work
> so the rotation survives a failed or throwing attempt.
>
> The Firestore consequence to know: **ordering by a field excludes documents that
> lack it.** A record without `aiAttemptedAt` is invisible to the sweep forever —
> which is why `enqueueReplyEnrichment` seeds it at creation and the backfill
> writes it too.

**Don't tighten the sweep interval to compensate for absent push latency** — the
webhook (below) is what relieves that.

### ⛔ Remaining — ops, not code

**Do them in this order — only step 1 actually depends on the BFF deploy:**

| Order | Step | Why here |
| :-- | :-- | :-- |
| 1st | **Deploy the Firestore index** (step 3 below) | Index builds are **async** and can lag. Deploying early is harmless — an unused index just sits — and it avoids "index not ready" on the sweep's first pass. |
| 2nd | **Run the backfill** (step 4 below) | Doesn't need the sweep deployed: it `PATCH`es Antiphony and writes enrichment docs directly. Transcription is async, so starting it early means transcripts land *while* you deploy. The `pending` markers wait. |
| 3rd | **Commit + deploy the BFF** | Puts the sweep route live. |
| 4th | **Resume the Scheduler job** (step 1 below) | The **only** step that genuinely blocks on the route existing — which is why it was created paused. |

**1. ✅ Cloud Scheduler job created 2026-07-20 — but it is `PAUSED`.** Job
`reply-enrichment-sweep` (`*/10 * * * *` UTC, 300s attempt deadline) exists in
`us-east4`. Paused deliberately: the sweep route is not deployed yet, and an
active job would 404 every 10 minutes. **Resume after the BFF deploys:**

```sh
gcloud scheduler jobs resume reply-enrichment-sweep \
  --project vox-pop-simple --location us-east4

# Then force one pass rather than waiting for the cadence:
gcloud scheduler jobs run reply-enrichment-sweep \
  --project vox-pop-simple --location us-east4
```

10 minutes is a starting point, not a tuned value — one pass covers 100 replies.
Watch the `[enrichment-sweep] pass complete` log line (it carries `examined` /
`scored` / `durationMs`) before changing it, and **loosen rather than tighten**
once the webhook lands.

> **The Cloud Scheduler API was not enabled on this project** (`gcloud services
> enable cloudscheduler.googleapis.com`) — enabled 2026-07-20. `us-east4` is a
> valid Scheduler location and needed no App Engine app.

> ⚠️ **The job's auth header is a literal copy of `SYSTEM_AUTH_TOKEN`, not a
> reference.** Every consumer binds the secret and picks up new versions on
> instance restart; this job does not. **A rotation must explicitly update it**
> (`jobs update http --update-headers`) or the sweep silently 401s every pass
> while everything else looks healthy. Pipe the command through
> `grep -viE "authorization|bearer"` — gcloud echoes the created/updated resource
> including headers, which is how the token leaked during the 2026-07-20
> rotation.

**2. ~~`GEMINI_API_KEY` into the BFF service.~~ ✅ Already done — this entry was
wrong.** Verified 2026-07-20 against the live service: `GEMINI_API_KEY` is bound
to `vox-pop-api` from Secret Manager (`GEMINI_API_KEY:latest`), present on the
serving revision, and the secret is populated (39 chars, created 2026-03-28). The
registry had carried it as outstanding since the pipeline was built.

Worth noting *how* it was confirmed, because "declared ≠ populated" is the trap
that ate hours of the #2 investigation: check the **serving revision**'s env (not
just `spec.template`), then check the secret has an **enabled version with a
non-zero payload**. A binding to an empty or unreadable secret looks identical to
a correct one in `services describe`.

If it ever goes missing, the symptom is `[enrichment-sweep] scoring not
configured` on every pass — logged loudly on purpose, because "nothing is being
scored" otherwise looks identical to "there are no replies."

**3. Deploy the Firestore index.** `firebase deploy --only firestore:indexes`.
The sweep query **fails** without it (Firestore rejects equality + `orderBy` on a
different field with no composite index). Note this repo's rule-deploy workflow
is intentionally manual — see the Manual Firestore rule deploys note.

**4. ✅ Backfill run 2026-07-20.** `scripts/backfill-reply-transcription.ts` —
all **3** replies in the corpus (11 creators walked, only one has replies) are
now opted into transcription, 0 failures. Two were `transcribe: ready` within
minutes, so the sweep should score on its first pass.

It enumerates from **Antiphony, not Firestore** — deliberately. Querying
`enrichments/replies/items` would miss exactly the replies that need it: a
pre-cutover reply nobody interacted with has **no enrichment doc at all**, so a
Firestore-driven backfill would skip it and report a clean run.

> **Two Antiphony contract facts this cost a failed run each to learn** — both
> now encoded in the script, both worth knowing before writing anything else
> against `/posts`:
>
> 1. **There is no global post listing.** `GET /api/v1/posts` 401s without
>    `X-Antiphony-Acting-Actor`; a service token alone buys nothing. The inbox
>    query is `?rootAuthor=<uid>` acting as that uid, so "every reply" is the
>    **union over creators** — which is why the script reads the `users`
>    collection at all.
> 2. **Listing and mutating need DIFFERENT actors.** Listing acts as the inbox
>    owner; `PATCH` authority belongs to the **post's own `authorId`**, and a
>    reply is written by the replier, not the creator. Acting as the inbox owner
>    for both succeeds only on a creator's *self-replies* and 403s on every
>    genuine audience reply — it looked like a 1-of-3 fluke here only because two
>    of the three were self-replies.

`PATCH` is **fire-and-poll, not fire-and-read** — its 200 returns a re-hydrated
view that looks like it might carry the transcript. It won't, for the same reason
the create path doesn't: at PATCH-receipt `transcribe` is `pending`. The sweep is
what completes the job.

### Antiphony webhook — spec'd, NOT built (contract confirmed 2026-07-20)

A `spec/enrichment-webhooks` branch in `bbthorson/antiphony` has a design doc
(`Status: proposed 2026-07-19`) with **no implementation**. The payload was
cross-checked against the **published** docs at `docs.antiphony.dev` and matches
the unmerged spec exactly, so **the contract below is confirmed, not
provisional.**

**⚠️ There will be no deploy signal to poll for.** The webhook is explicitly not
a public API surface — no OpenAPI change. Watching `api.antiphony.dev/openapi.json`
will never tell you it shipped; the only signal is the Antiphony repo.

**Payload types will NOT ship via `@antiphony/shared`** (the spec says "no
contract or exported-type change"). The consumer must define this locally:

```ts
type StageSettledEvent = {
  originAppId: string;                                  // tenant; ours is voxpop
  postId: string;
  stage: 'denoise' | 'trim' | 'transcribe' | 'waveform';
  status: 'ready' | 'failed' | 'skipped';                // terminal only; never `pending`
  occurredAt: string;                                    // ISO; ordering + replay detection
};
```

Auth is **HMAC-SHA256 over the raw body**, `X-Antiphony-Signature: sha256=<hex>`,
per-tenant secret — *not* a bearer token. This means the BFF needs a **raw-body**
route (Hono's JSON parsing discards the exact bytes the signature covers).

**The sweep is a permanent peer, not a casualty of the webhook.** Antiphony's own
spec says so — delivery is best-effort with no queue and no dead-letter, and
there's a specific window where a stage settles, fires, then dies before releasing
its lease, making that webhook **"more likely lost than duplicated."** The webhook
delivers latency; the sweep delivers the guarantee. When it ships it **swaps the
trigger, not the logic**: verify HMAC, call the same code the sweep calls.

**Dedupe rule — "latest wins", NOT "ignore if seen."** Easy to get backwards.
Delivery is at-least-once, but a repeated `(postId, stage)` is not always a
duplicate: when a byte-mutating stage re-runs, derived stages legitimately go
`ready → pending → ready`, and that second `ready` describes a **new artifact**.
Suppressing it as "already seen" would pin the enrichment to a stale transcript.
Key on `(postId, stage)`, take the latest, tiebreak on `occurredAt`.

The payload deliberately carries **no artifact** — the status tells you whether
the artifact is worth fetching; the hydrated `GET` is where you fetch it.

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

## Firestore index drift — `firestore.indexes.json` was not descriptive of live state — `[issue]`

Found 2026-07-20 while deploying the #8 sweep's composite index. Running
`firebase deploy --only firestore:indexes` created **six** indexes, not one: five
had been sitting in the file undeployed, two of them for about a year.

**Why it happened:** index/rule deploys in this repo are deliberately manual (the
CI workflow is intentionally broken — see the Manual Firestore rule deploys
note). Nobody was running them, so the file drifted into being *aspirational*
rather than descriptive, and nothing catches that.

**What was undeployed:**

| Indexes | From | Assessment |
| :-- | :-- | :-- |
| 2 × `items` COLLECTION_GROUP (`connectorType` + `settings.phoneNumber` / `settings.voxpopNumber`) | `1c3953c7`, telephony connector-config migration | **Legitimate and now live** — they back the call-forwarding reverse lookup `call-forwarding-lookup.ts` still serves. Had been missing since 2026. |
| 3 × `posts` (`originAppId` + …) | `c28d8203`, "Stream 1 PR2 — core-api /posts endpoints" | **Stale.** They index a `posts` collection this project no longer writes: core-api was deleted in Stream 4 E2 and canonical posts moved to Antiphony's own service. **Removed from the file 2026-07-20**; deleting the live ones needs a deliberate `firebase deploy --only firestore:indexes` and confirming the deletion prompt. |

**✅ Resolved 2026-07-21 — the `prompts`/`replies` indexes were stale too; removed
from the file.** The five (`replies` ×1, `prompts` ×4) were the old author/org
dashboard-prompt listings and the "replies for a prompt, newest first" feed —
exactly the reads that moved to Antiphony. Evidence, not assumption:

- **The BFF never queries these collections.** Every field-filtered Firestore
  query in `apps/vox-pop-api/src/adapters/outbound/firebase/` hits either the
  `items` collection-group (telephony reverse-lookup) or `enrichments/replies/items`
  (the sweep) or a single-field `.where(...).limit(1)` on `users`/`organizations`.
  None touch top-level `prompts`/`replies`.
- **The only remaining `prompts`/`replies` access is in `functions/` + scripts**,
  and none of it needs a composite: `triggers/prompts.ts` filters replies by
  `promptId` equality only (**no `orderBy` exists anywhere in `functions/`**, so the
  automatic single-field index serves it); `backfill-prompt-aggregates.ts` uses two
  equality filters (`promptId` + `status`), served by single-field zigzag merge, and
  doesn't match `(promptId, createdAt)` anyway; everything else is `.doc(id)` or an
  unfiltered `.get()`. The seed route only writes.

Same posture as the `posts` row above: **removed from the file; deleting the live
indexes is a separate `firebase deploy --only firestore:indexes` that confirms the
destructive prompt** (do the `posts` and `prompts`/`replies` deletions in the same
pass). The file now lists only the 3 `items` indexes that are actually queried.

**Worth a guard.** The failure mode is silent in both directions: a needed index
missing until a query fails in production, and dead indexes accumulating with
nobody noticing. A CI check diffing `firestore.indexes.json` against
`gcloud firestore indexes composite list` would catch both.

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
