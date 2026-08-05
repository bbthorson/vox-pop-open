---
status: active
last_validated: 2026-08-05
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
| — | Relationships tab surfaces nothing | Explained — expected; latent bug fixed | Nothing; Cause 1 self-resolves on first real reply, Cause 2 fixed 2026-07-22 |
| — | Telephony deploy | ✅ Closed 2026-08-05 | Verified by real traffic: 5× `voicemail written as a reply post` + 5× SMS invite in the service log; webhook is pointed |
| — | CRM notes/tags silently 404'd | ✅ Fixed 2026-07-25 | `apps/relationships` folded into the BFF at `/api/v1/people/*`; service deleted |
| — | XFF trusted-proxy hop count | ✅ Confirmed in prod 2026-08-05 | Real sign-in emitted a 3-entry chain; 2 hops lands on the client. Diagnostic downgraded to `debug` |
| **#8b** waveform | Dead trigger cluster deleted | ✅ Done 2026-07-21 | Deleted (1,843 lines) + 6 fns undeployed; liveness confirmed dead |
| **#8b** video | Video stays app-tier | ✅ Decided 2026-07-21 | Antiphony is waveform-only forever; keep `videoService`; optional `embed.waveform`-consume rewire |
| — | Per-prompt/profile **OG images** are gone | Regression, found 2026-08-02 auditing the Astro migration | Both `opengraph-image.tsx` routes were Next `ImageResponse` handlers, deleted in the migration with no replacement — shared prompt links now unfurl with no image, and oEmbed's `thumbnail_url` (which pointed at them) had to be dropped rather than advertise a 404. Restoring needs a Workers-compatible renderer (satori + resvg-wasm) since `next/og` cannot run here |
| — | `videoService` ffmpeg fallback is wired to nothing | ✅ Fixed 2026-08-05 | Retry wired: `renderWithTextFallback` runs the branded args, and on a drawtext/font failure re-renders waveform-only rather than losing the video; unrelated ffmpeg failures still fail fast. 6 new tests |
| **Drift #1** | `functions/` outside the adapter layer | ◑ Mostly resolved | Dead reply/prompt triggers deleted; only live video/org tier-2 code remains as low-pri adapter drift |
| **#4b** | New-prompt creation redesign | ✅ Done 2026-07-26 | Dot recorder (steps 1–2) shipped with `embed-ui`; distribute step + shared `SharePromptDialog` landed 2026-07-26 |
| — | AT Proto profile import at signup | Optional | One-time seed from Bluesky profile (3c publish dropped) |
| — | BFF can't mark a reply **unread** | ✅ Fixed 2026-08-05 | Enrichment port clears a field on `null` (→ `FieldValue.delete()`), `DELETE /replies/{postId}/read`, and a **Mark unread** row action; see § Reply read-state |
| — | No **delete** path for a reply at any tier | Web action removed 2026-07-25 (it always 400'd) | Platform-tier post deletion in `bbthorson/antiphony`; see § Reply deletion |
| — | **Data export** promised in the privacy policy, doesn't exist | Bulk export in progress; download serves raw WebM/Opus | Transcode+name on download, then bulk export, then restore the copy; see § Data export |
| — | Org-scoped prompts return viewer-scoped/empty content | ◑ Routes repaired 2026-07-26; feature still gated | `?orgId=` filter on `GET /posts` in `bbthorson/antiphony`, then write the facet; see § Org-scoped prompts |
| — | Dot playback has no seek, speed, or elapsed time | Regression, unnoticed since the dot migration | Decide whether `ListenDot` grows a scrub affordance; see § Dot playback |
| — | `ListenDot` / `ReplyDot` duplicate playback + disagree on `DotMark` | Found 2026-07-28 | Fold `ReplyDot`'s review preview into `ListenDot`; see § Dot convergence |
| — | `[doc-only]` tail | Parked | Named triggers; see § Deferred |

### CRM notes/tags 404'd silently — fixed 2026-07-25

`apps/relationships` (per-viewer CRM notes/tags + identity-merge) was a tier-2
deployable that **was never deployed**, and the dashboard's
`NEXT_PUBLIC_RELATIONSHIPS_BASE_URL` was set in no config — not
`apphosting.web.yaml`, not anywhere. `resolveRelationshipsBase()` therefore fell
through to its same-origin dev fallback, so `PersonDetailPanel`'s
`/people/{uid}/notes` calls landed on apps/web, which has no such route.

The failure was invisible: the GET 404 surfaced as `{ notes: '', tags: [] }` via
React Query's `undefined`, an added tag appeared optimistically and then rolled
back, and the only trace was a `console.error` in the user's browser. Not yet
user-visible only because the Relationships tab is still empty (the `people`
projection has no documents), so the panel was unreachable — it would have
broken on the first real audience reply, i.e. the same event that fills the tab.

**Fixed by folding the four routes into the BFF** under `/api/v1/people/*`,
next to the audience list they annotate. Storage
(`enrichments/people/items/{viewerUid}_{targetUid}`) is unchanged, the
relationships service and its `apphosting.yaml` are deleted, and
`relationshipsApi` / the `.relationships` authenticated wrapper are gone. The
CRM extraction never met the § 5 tier-2 heuristics: no external dependency, no
independent latency budget or scaling profile, four routes.

**Guardrail:** the same-origin fallback now logs an actionable error naming the
missing variable when it engages in a production build. This still applies to
`NEXT_PUBLIC_TELEPHONY_BASE_URL`, which IS set — but that one already cost a
debugging cycle (da723de), and it was the last resolver of this shape.

**#8 (reply AI scoring) closed 2026-07-21** — pipeline live and verified in prod,
moved to the archive. Everything now open is blocked on a decision, waiting on an
observation, or deliberately deferred. The one latent code bug — the
silent-drop in the Relationships tab — was **fixed 2026-07-22** (§ Cause 2 below);
what remained of its premise turned out to be already handled by `ensureUserForPhone`.

### Recommended order for a fresh session

The remainder splits by **what unblocks it** — most is waiting on a product
decision, not on engineering time. A cold session should work these in order:

1. **Decisions only the product owner can make.** — **None open as of 2026-08-05.**
   The bulk-export scope question (added 2026-07-28) was answered that day:
   **audio only, with listener-CRM export noted as a later addition** — see § Data
   export. Everything older is decided: video-vs-Antiphony resolved 2026-07-21
   (Antiphony is waveform-only forever, video stays app-tier — see § #8b), and AT
   Protocol publishing (prompts *and* profile/3c) is all dropped.
2. **Small, unblocked tasks (just do them, no decision needed).**
   - ✅ **Dead reply/prompt trigger cluster — DELETED 2026-07-21.** 1,843 lines removed
     (`triggers/replies.ts` + `prompts.ts` + `waveformService.ts` +
     `voiceIsolationService.ts` + `aiService.ts` + `backfill-ai.ts`) and 6 Cloud
     Functions undeployed. Liveness was confirmed dead first (no live writer, zero
     invocations in 30 days, newest doc 2026-06-02); the BFF `runReplyEnrichment` pull
     pipeline already enriches new replies. *(The once-mooted follow-on — persist
     `embed.durationMs`/`embed.waveform` onto `runReplyEnrichment` — is **decided
     SKIP 2026-07-21**; see § #8b for why: no gap, no consumer, cuts against the
     no-stale-copy rule.)*
   - ✅ **XFF hop count — 2-hop logic ported to apps/web 2026-07-21.** Prod App
     Hosting logs for the `vox-pop` backend showed `remoteIp` uniformly in the GFE
     range `192.178.13.x` (14/14), matching H5's measured chain — so the rightmost
     read *was* bucketing on Google infra. Fixed by porting the BFF's hardened 2-hop
     `extractClientIp` (+ `TRUSTED_PROXY_HOPS` env override) into
     `packages/web-api/rate-limit.ts`, carrying a self-verifying `xff diagnostic`
     log. **Confirmed in prod 2026-08-05** — see below.

**✅ Closed 2026-08-05.** The diagnostic had never fired: the only same-origin
routes still carrying a rate limit are `auth/session` and `atproto/*`, so the line
emits solely on a sign-in, and there hadn't been one in 14 days. A real sign-in on
`inbox.voxpop.audio` produced 13 samples, all identical in shape:

```
xff:      208.80.35.66, 35.219.200.205, 192.178.13.x
clientIp: 208.80.35.66
```

**Three entries** (`client, GCLB, GFE`) — settling the 2-vs-3 question the
`remoteIp` sample couldn't — so the default `TRUSTED_PROXY_HOPS=2` lands exactly
on the client. Every sample extracted a real public IP; none showed a Google infra
range or `unknown`. The diagnostic is now at `debug` rather than deleted, matching
the BFF's line: the detector survives a future topology change (raise the level to
re-arm it) without writing a client IP to Cloud Logging on every rate-limited
request.
3. **Launch track (own effort, gated on Twilio setup).**
   - **Telephony deploy** — `deploy-telephony.yml` + the
     `NEXT_PUBLIC_TELEPHONY_BASE_URL` landmine + Twilio secrets. *(The
     Relationships-tab Cause 2 that used to ride here is **fixed** — see § Cause 2.)*
4. **Parked — no action until a named trigger fires.** Everything under *Deferred
   by design / Migrations / Features* and the *Open Design Questions* table. Leave
   them; they're correctly deferred.

> Context for a cold start: the 2026-07-21 session also simplified the settings
> page (Bluesky-login / phone-2FA / Call-routing, PR #749) and recorded the
> channels model in `specs/channels.md` + the `settings-channels-simplification`
> memory. The **outbound = share button** decision there is what tips Prompts →
> Bluesky toward "drop."

---

## Relationships tab surfaces nothing — mostly expected; latent bug fixed — `[doc-only]`

Recorded 2026-07-21 after the tab was observed empty. **Two causes; the first is
not a bug (self-resolves), the second was and is now fixed (2026-07-22).** Don't
chase the whole thing as one.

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

### Cause 2 — anonymous-caller replies got silently dropped — FIXED 2026-07-22 (`[issue]`)

`people.ts` drops any replier without a hydratable `users/{uid}` profile
(`if (!profile) return []`). The original framing here — "phone/lite repliers get
dropped, gated on the unbuilt phone→authorId hydration" — turned out to be
**mostly stale**: that hydration shipped as `ensureUserForPhone`
(`user-identity-write.ts`, Stream 4 F7 C), which seeds a real `users/{uid}` doc
(`handle: ''` + `phoneNumber`) for **every caller-ID'd caller**, precisely so the
People join hydrates. A phone reply with caller ID already surfaces correctly and
renders its number via `PersonListItem`'s `isLiteUser` branch.

The genuine residual was **narrower**: a caller who *withholds* caller ID.
`resolveCallerUid` (`ivr-service.ts`) attributes those to the shared
`ANONYMOUS_REPLIER_UID` sentinel (`'guest_sip'`), which has **no `users/` doc by
design** — an unknown number can't be a person. That reply still got recorded in
the rollup (`recordPersonReply({ personUid: 'guest_sip' })`) and then dropped at
hydration: correct count written, zero rows shown, no error — the same silent-drop
shape as the config-absent bugs elsewhere in this doc.

**Fix (2026-07-22):** the sentinel moved to `packages/shared`
(`ANONYMOUS_REPLIER_UID` in `types/records.ts`) so telephony and the BFF agree on
the exact string; `people.ts` now synthesizes a minimal **"Anonymous"**
`ProfileView` for that sentinel only (no handle, no phone → the UI's
`handle || 'Anonymous'` fallback applies), while **every other** missing profile
(a deactivated/deleted real user) still drops as before. Product decision (Brad,
2026-07-22): an anonymous caller *does* appear as a single "Anonymous · N replies"
row rather than being invisible. No live impact was ever reachable — telephony is
undeployed and the `people` collection is empty — so this was latent hardening for
launch.

---

## Telephony — deployed, wired, and verified by real calls — ✅ closed 2026-08-05

`apps/telephony/` is a complete hexagonal Hono deployable (adapters, middleware,
its own `system-auth`, tests) whose only upstream is the BFF.

**Correction (2026-07-24): it IS deployed.** The Cloud Run service
`vox-pop-telephony` (us-east4) was hand-deployed 2026-07-22
(`COMMIT_SHA=manual-428b27a2`); `/health` and `/` both answer as
`vox-pop-telephony`. What was still missing on 2026-07-24 was the *deploy
automation* and the *Twilio wiring* — both now partly closed (see checklist).
Twilio number acquired 2026-07-24 (`+12628103616`, `TWILIO_PHONE_NUMBER` secret
v1).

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

- [x] **`deploy-telephony.yml` → Cloud Run (2026-07-24)** — near-copy of
      `deploy-bff.yml`; builds `./Dockerfile.telephony` via the `--source .`
      Cloud Build path (the workflow copies it over `./Dockerfile` in its
      ephemeral checkout, since `--source` only builds a root file literally
      named `Dockerfile` and that one is the BFF's). `apps/telephony/apphosting.yaml`
      retired in the same change.
- [x] **Twilio secrets in Secret Manager (2026-07-24)** — all three
      (`TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER`) exist
      with enabled v1 values, automatic replication.
- [x] **Bind the Twilio secrets onto the `vox-pop-telephony` service (2026-07-24).**
      Granted `roles/secretmanager.secretAccessor` on each Twilio secret to
      `firebase-app-hosting-compute@vox-pop-simple.iam.gserviceaccount.com` (their
      IAM policies were empty), then `gcloud run services update
      vox-pop-telephony --update-secrets=…` (merge — `SYSTEM_AUTH_TOKEN` preserved).
      Revision `vox-pop-telephony-00002-vnd` serves 100%; all four secrets mount and
      `/health` is green (the clean start proves the compute SA can read them).
- [x] **`NEXT_PUBLIC_TELEPHONY_BASE_URL` into `apphosting.web.yaml` (2026-07-24)** —
      set to `https://vox-pop-telephony-sfvude7xuq-uk.a.run.app` (`BUILD` + `RUNTIME`,
      beside `NEXT_PUBLIC_VOXPOP_API_BASE_URL`). **Effective on the next inbox App
      Hosting build** — it's a `NEXT_PUBLIC_*` var inlined into the client bundle, not
      a live toggle. Was the silent-404 landmine: unset, `client.ts` falls back to
      same-origin and `CallForwardingSetup` would 404 against `inbox.voxpop.audio`,
      which serves no such route.
- [x] **PR-E4: Twilio-facing webhook ingress (2026-07-24).** Twilio now calls
      telephony directly, authenticated by request signature. Added
      `middleware/twilio-signature.ts` (`requireTwilioSignature` — validates
      `X-Twilio-Signature` with the bound `TWILIO_AUTH_TOKEN`, stashes the parsed
      form on `c.var.twilioForm`), swapped it for `requireSystemAuth` on all four
      `/webhooks/sip` routes, deleted the now-dead inbound `system-auth.ts`, fixed
      the IVR callback URLs (`/api/v1/webhooks/sip/*` → root `/webhooks/sip/*`),
      and pointed the out-of-band webhook URLs (dedicated-number voice URL,
      verify-callback) at the new `getTelephonyBaseUrl()` instead of apps/web.
- [x] **`TELEPHONY_PUBLIC_BASE_URL` set (verified 2026-08-05)** — reads
      `https://vox-pop-telephony-sfvude7xuq-uk.a.run.app` on the live service,
      alongside `TELEPHONY_AUDIO_FUNCTION_URL`.
- [x] **`ALLOWED_ORIGINS` set (verified 2026-08-05)** — the CORS allowlist for
      browser-direct dashboard calls is present on the service and includes
      `https://inbox.voxpop.audio`, so the Settings → call-forwarding preflight
      passes. Note the value still lives **only** on the Cloud Run service —
      telephony deploys via `gcloud run deploy` (App Hosting retired), so there is
      no committed source of truth and no sibling carries a copy (the
      relationships service, which used to commit its list in an `apphosting.yaml`,
      folded into the BFF 2026-07-25). Canonical value in
      [`docs/telephony-setup.md`](telephony-setup.md) § Deploy prerequisites
      (item 3).
- [x] **Point the Twilio console webhook at `…/webhooks/sip` (confirmed 2026-08-05)**
      — not verifiable from the repo or from `gcloud` (it lives in the Twilio
      console), but the service logs prove it: Twilio would never have reached
      `/webhooks/sip` otherwise. See [`docs/telephony-setup.md`](telephony-setup.md)
      § Deploy prerequisites.
- [x] **End-to-end verified (confirmed by Brad 2026-08-05; logs date it earlier).**
      The `vox-pop-telephony` service log carries the whole loop, five times over:
      `[IVR] voicemail written as a reply post` ×5 and `[IVR SMS] Invite sent` ×5,
      plus one `[Twilio] Placed verification call`. Real calls arrive, get routed
      by the IVR, land as reply posts in the inbox, and the caller gets the
      follow-up SMS.

**✅ Closed 2026-08-05.** The service is deployed, *current* (revision built from
`7ca4d867`, 2026-08-05T02:33Z), all four secrets bound (`SYSTEM_AUTH_TOKEN` + the
three Twilio values), `TWILIO_PHONE_NUMBER` = `+12628103616`, and verified by real
traffic. The earlier Twilio error-22300 blocker (account couldn't provision
long-code numbers) is resolved.

**One behaviour worth knowing, working as designed.** Over the same log window,
`[audio] prompt audio is not a Twilio-playable type` fired 10×, but
`[IVR] rendition not ready; warming cache and speaking title this call` only 2×.
Read together that says: the creator's raw prompt audio is **never** directly
playable by Twilio (it's WebM/Opus), so *every* call depends on the rendition
service — and it's working, hitting cache 8 times out of 10. The 2 misses are the
documented first-call-after-a-prompt-changes degradation (`ivr-service.ts:289`),
where the caller hears the title spoken rather than the recording. Not a bug, but
it means the rendition service is load-bearing for telephony, not a fallback. It's
the same raw-WebM/Opus root cause as § Data export's "transcode on download".

Note `ConnectorTypeSchema` is `z.ZodEnum<["telephony"]>` — telephony is still the
*only* connector type, so the BFF's connector control plane serves exactly one
connector. That's now a shape observation rather than a risk: the one connector
works end to end.

---

## Needs observation before it can be sized

### apps/web and the BFF disagreed on the trusted-proxy hop count — FIX SHIPPED 2026-07-21

Found during the #5 review (2026-07-16); **fixed 2026-07-21**, one post-deploy
read left to confirm.

`apps/vox-pop-api/src/lib/client-ip.ts` reads the entry **2** hops in from the
right (`TRUSTED_PROXY_HOPS`), because the June 2026 H5 investigation measured the
App Hosting chain as `<client>, <GCLB>, <GFE>` and found a 1-hop read bucketed
every request on the stable GCLB IP. `packages/web-api/rate-limit.ts` used to take
the **rightmost** entry — the 1-hop read H5 identified as wrong.

**Prod data confirmed the bug (2026-07-21).** The `vox-pop` App Hosting service
logs show `httpRequest.remoteIp` uniformly in the GFE range `192.178.13.x` (14/14
sampled request entries; zero real client IPs, zero `35.219.x`) — byte-for-byte
H5's documented `<GFE-ip 192.178.13.x>` hop. apps/web runs on the same App Hosting
ingress, so the rightmost read *was* returning a Google infra IP and its same-origin
routes (`auth/session`, `atproto/*`) shared **one** bucket per preset — `auth`
(5/min) and `burst` (20/min) effectively global. Low pre-beta volume is why it was
never reported.

**Fix:** ported the BFF's hardened `extractClientIp` into
`packages/web-api/rate-limit.ts` — take the entry `TRUSTED_PROXY_HOPS` (default 2)
in from the right, plus the IPv4-mapped-IPv6 unwrap, with a `TRUSTED_PROXY_HOPS`
env override so a topology change is a config flip. The two implementations now
mirror each other (comments cross-reference).

**The one thing the `remoteIp` sample couldn't settle** was whether apps/web's XFF
*header* carries 2 entries (`client, GCLB`) or 3 (`client, GCLB, GFE`) — which
decides whether 2 hops lands exactly on the client. The fix shipped a
self-verifying `[rate-limit] xff diagnostic` log (mirroring the BFF's H5 probe) to
answer it. **Answered 2026-08-05: 3 entries, and 2 hops is correct** — see the
Executive summary's XFF entry for the captured chain. Diagnostic downgraded to
`debug`; flipping `TRUSTED_PROXY_HOPS` in `apphosting.web.yaml` remains a config
change with no redeploy if the topology ever moves.

---

## #8b — Enhancement rewiring: video + waveform — RESOLVED 2026-07-21

Split out of #8 on 2026-07-20. Covered the `functions/`-hosted enhancements that
are **not** part of the scoring pipeline. **Both halves are now closed:** waveform →
dead-code deletion (done); video → decided app-tier (no code change needed). Kept
here (not archived) for the pipeline documentation below, which the follow-on work
references. **2026-07-21 the two halves diverged:**

**Waveform → NOT a clean delete (re-checked 2026-07-21).** The earlier "just
delete it" call was wrong — it looked only at the display peaks and missed the
duration coupling. The nuance:

- **Display peaks ARE redundant.** Antiphony's hydrated view returns
  `embed.waveform` as a `number[]` (verified 2026-07-21 against the live contract:
  `embed.waveform: [ … ]` + `embed.processing.waveform`), and our own shared schema
  already carries it — `packages/shared/types/audio.ts:65` models
  `waveform: z.array(z.number().int().min(0).max(100))` on the view. For *rendering*,
  the local peaks are dead; anything that needs them (e.g. a future waveform→video
  renderer for Bluesky sharing) can read `embed.waveform` off the composed view.
- **But `computePeaks` is not a pure peaks function.** It returns
  `{ peaks, durationSec }`, and `durationSec` is load-bearing: `triggers/replies.ts:413`
  gates the (paid) Gemini transcription on `durationSec < MIN_TRANSCRIBE_DURATION_SEC`
  before spending the call. It's also imported live by `triggers/prompts.ts:91` and
  `functions/scripts/backfill-ai.ts:27` (and mocked in `triggers.test.ts`).

**The persist-on-our-side pipeline already exists and is live — this is just a
second stage on it.** The "post to Antiphony → it processes async → we get updated
→ we persist on our side" loop is exactly what shipped as #8 (closed 2026-07-21) for
transcription/scoring. The retirement rides that, it does not build anything new:

- **The pattern.** `runReplyEnrichment(postId)` (`apps/vox-pop-api/src/lib/reply-enrichment.ts`)
  is the whole job as a function of a post id: read the post from Antiphony, look at
  `embed.processing.<stage>`, and when `ready`, persist to
  `enrichments/replies/items/{postId}` (our side). It reads `post.embed` already.
- **How it gets triggered today (pull).** Two triggers, one logic: a fire-and-forget
  kick at the create seam (`enqueueReplyEnrichment`, `reply-creation.ts:140`), plus the
  reconciliation **sweep** (`Cloud Scheduler → POST /api/v1/system/enrichment/sweep`,
  `enrichment-sweep.ts`) that re-runs every still-`pending` record. The sweep is the
  *guarantee* — at create time the stage is essentially always `pending` because
  Antiphony returns the id before processing finishes.
- **The webhook is the third trigger, and it's the only missing piece.** Antiphony's
  stage-settled webhook is spec'd (`specs/enrichment-webhooks.md` **in the
  `bbthorson/antiphony` repo**, not here) but built on neither side. When it lands it
  **swaps the trigger, not the logic**: its handler verifies the HMAC, then calls
  `runReplyEnrichment(postId)` — the same function the sweep calls. Two load-bearing
  constraints from the spec, already honored in the code: the webhook is a **latency
  optimization, never a second source of truth** (the handler re-reads the post; it
  must not consume the payload's `status` as data), and it is **not a replacement for
  the sweep** (best-effort delivery — trusting it alone silently drops enrichments).

So retiring `waveformService.ts` = extend `runReplyEnrichment` to also read
`embed.durationMs` + `embed.waveform` (gated on `embed.processing.waveform === 'ready'`)
and persist them into the same enrichment record — then delete the local ffmpeg path.
No new pipeline, no webhook prerequisite. Watch the **unit**: Antiphony is `durationMs`
(ms), the legacy gate constant is `MIN_TRANSCRIBE_DURATION_SEC` (s).

**The old duration-gate does NOT need rewiring — it's already superseded.** In the
`functions/` path, `durationSec` gated *whether to transcribe*. In the live pipeline
that decision belongs to **Antiphony** (it owns the `transcribe` stage and can
`skip` it → `processing.transcribe === 'skipped'`, which `runReplyEnrichment` already
handles). So there is no app-side transcription gate left to preserve; duration
becomes plain persisted metadata, not control flow.

**The `functions/` waveform path is vestigial — CONFIRMED DEAD 2026-07-21, and
that's the real cleanup.** `triggers/replies.ts` / `prompts.ts` fire on
`replies/{replyId}` / `prompts/{promptId}` **Firestore** docs, but nothing writes
those collections anymore. Verified three ways:
- **No live writers (static).** `createReplyOrchestrated` only POSTs to Antiphony;
  neither the BFF nor telephony writes any `prompts/`/`replies/` Firestore doc. The
  last writer — the `inbox_<uid>` voicemail seed — is explicitly removed
  (`system-atproto-signin.ts:166`, `voicemail-routing.ts:14`, `ivr-service.ts:41` all
  document it as dead). Only the dev seed route + manual backfill scripts write these
  collections now.
- **Zero invocations (runtime).** `onReplyCreated`, `transcribeAndScore`,
  `onPromptCreatedTranscription`, `trackNewReplier` logged **zero invocations across
  the full ~30-day Cloud Logging retention window**.
- **Stale data (Firestore).** Newest `replies/` doc is 2026-06-02; newest real
  `prompts/` doc is the 2026-06-15 inbox seed from the now-removed path. All predate
  the greenfield cutover, and the recent ones failed with the ffmpeg *"Could not parse
  audio URL to storage path"* error — the path was already broken before it went
  dormant.

So this is a **dead-code deletion, not a rewire**: delete `triggers/replies.ts` +
`triggers/prompts.ts` + `waveformService.ts` and **undeploy** the corresponding
functions (`onReplyCreated`, `transcribeAndScore`, `onPromptCreatedTranscription`,
`trackNewReplier`, and the reply/prompt `*Updated` handlers on the same dead
collections). There is no live behavior to preserve — the BFF pull pipeline already
enriches new replies. This *is* the bulk of Drift #1; do it there.
(`triggers/organizations.ts` → `onOrgMembershipChanged` is separate — orgs may still
be written — so scope the delete to the reply/prompt triggers.)

**Persisting waveform/duration onto `runReplyEnrichment` → DECIDED SKIP (2026-07-21).**
Once mooted as an optional follow-on ("if we want them queryable app-side"). Audited
2026-07-22 and dropped — three reasons, none of which a future session should
re-litigate without a *concrete* query need:
- **No rendering gap.** `packages/web-api/antiphony-view-adapter.ts` already maps
  `embed.waveform → waveformPeaks` and `embed.durationMs → duration/audioDurationSec`
  off the Antiphony view, for **both** prompt and reply views (lines ~145/169/194).
  Display is fully served, Antiphony-first.
- **No query consumer.** Nothing in the app-data layer does a `where`/`orderBy` on
  duration or waveform, and the enrichment record doesn't carry the fields. Persisting
  them adds queryability that zero code uses.
- **It fights an explicit pattern.** `reply-enrichment.ts` deliberately does **not**
  persist the transcript locally (see its `NOTE:` at the final `update()` — "copying
  the transcript here would create a second copy that silently goes stale if the stage
  is ever re-run"). Waveform/duration are the identical case: Antiphony-delivered,
  re-runnable stages. Persisting them re-introduces exactly the staleness that note
  avoids.
- **Reopen only** when a real app-side query lands (e.g. "sort replies by length",
  "filter clips > N seconds") — then persist *that* field with a re-read on stage
  re-run, not a blind copy.

**Video → DECIDED 2026-07-21 (product owner): app-tier, permanently. No block.**
Antiphony will **never** produce video — it only ever computes the waveform, and
turning that waveform into a visualization is an **app-tier** concern. There is no
split-service question: video stays in the app tier, which is already where it lives.
- **The current implementation already matches the decision and is wired live.**
  `functions/src/services/videoService.ts` + `callable/generateVideo.ts`
  (`generateSocialVideo`) is app-tier tier-2 code, and unlike the deleted triggers it
  has a real caller path — `apps/web/src/lib/video/generate-video.ts` →
  `use-video-generation.ts`. So it is **not** dead code; it stays.
- **Optional follow-on (implementation, not blocked): render from `embed.waveform`.**
  `videoService` today re-analyzes the raw audio with FFmpeg `showwaves` (`[0:a]`) to
  draw the wave. Since Antiphony now delivers the peaks as `embed.waveform`, the app
  could instead render the visualization from that array — dropping the audio
  re-analysis. Worth it only if we want to shed the FFmpeg audio dependency or keep the
  shared video visually identical to the displayed waveform. Not required, not
  launch-blocking.

With this decided, the "gated on a product owner" tier was empty as of 2026-07-21.
(One new decision landed 2026-07-28 — bulk-export scope; see § Data export.)

---

## Architecture Drift (Code ≠ Theory)

### 1. Direct Firebase imports in `functions/` outside the adapter layer (blocked) — `[issue]`

**Scope:** `functions/`-only. The architecturally load-bearing layers are clean
and stay clean — `packages/shared` is Firebase-free, and the BFF keeps all
Firebase wiring in `adapters/outbound/firebase/`.

**The dead half was DELETED 2026-07-21** — the reply/prompt trigger cluster +
`waveformService.ts` + `voiceIsolationService.ts` + `aiService.ts` are gone (1,843
lines, 6 fns undeployed). What remains as genuine adapter-drift is only the **live**
`functions/` surface:

**Files (remaining after the deletion):** `functions/src/utils/storage.ts`,
`functions/src/triggers/organizations.ts` (`onOrgMembershipChanged` — orgs still
written), `functions/src/services/replyEnrichmentDualWrite.ts` + `videoService.ts`,
`functions/src/callable/generateVideo.ts` (all three the live app-tier video path).
(`functions/src/admin.ts` is the legitimate Admin SDK init — expected, not drift.)

**Drift:** direct Firebase imports / external-API coupling that should sit behind
outbound adapter interfaces. **Blocked** on service-to-service DI; `functions/`
was never adapter-ized. Lowest priority of the open drift items — closed-source
tier-2 surface, not on the open-core boundary. Now mostly the video path, which is
**decided app-tier** (see § #8b) and staying — so this is ordinary low-priority
adapter cleanup, no longer entangled with any product decision.

> **The dead-code half is done (2026-07-21).** The reply/prompt trigger cluster that
> fired on the now-unwritten `replies/`/`prompts/` collections was deleted +
> undeployed (evidence in § #8b). What legitimately remains as *drift to refactor*
> (vs. delete) is only the still-live surface: `utils/storage.ts`, the video path
> (`videoService.ts` + `generateVideo.ts` — decided app-tier and staying, § #8b), and
> `triggers/organizations.ts` (orgs still written). All low-priority adapter cleanup,
> none of it blocked on anything.

---

## #4b — New-prompt creation redesign — RESOLVED 2026-07-26

(Was the sole entry under "Deferred by design"; that tier is now empty.)

**The original entry:** Replace the pulsating rectangular card with the same dot-recorder UX the replier
sees on the prompt page (record dot up top, then title + description), so creating
a prompt feels like building the prompt page. Single-button (no two-button reply
split). Then a **third step: distribute** — surface the shareable URL after
creation. That distribute view is wanted in **two** places (post-creation and the
dashboard prompt share action), so build it **once** as a shared component.

**Steps 1–2 landed with the `embed-ui` carve-out.** `CreatePromptForm` renders
`RecordingContent` from `@vox-pop/embed-ui` — the same component family (and the
same `DotMark` / `HairlineRipple` / `CaptureSweep` / `useAudioRecorder` graph)
that backs `ReplyDot` on the public page, single-button, with the detail form
gated behind an explicit accept.

**The #3 `CaptureSweep` occlusion was NOT fixed by that, and is fixed now
(2026-07-26).** This entry carried it as a blocker — "the `DotMark` is only 80px,
exactly the size of the opaque record button covering it" — and the source *looked*
like it had been resolved, because `CreatePromptForm` wrapped the recorder in a
`w-[min(78vw,22rem)]` div. Measured in a real browser, the `DotMark` was still
**84px**: `dotClassName="w-full h-full"` resolved against `RecordingContent`'s own
flank-cluster and `motion.div`, both auto-width, and a percentage against an
auto-sized parent collapses to the *content* size — the 80px button plus its
border. So the 352px wrapper held an 84px dot and both `CaptureSweep` and
`HairlineRipple` painted underneath it, invisible.

Fixed by sizing the dot with **explicit lengths on `dotClassName`**
(`size-[min(78vw,22rem)]` ↔ `size-40`), which is how `PublicPrompt` has always
sized `ReplyDot`. Verified visually: the sweep now renders inside the ring during
capture. **Lesson for the next reuse pass — `w-full` is not a safe way to size any
of the dot components; they own their own `DotMark` behind auto-width wrappers.**

**Step 3 (distribute) landed 2026-07-26.** `SharePromptDialog`
(`features/dashboard/`) is the one share surface — public link (OS share sheet
with clipboard fallback), embed snippet, and a hand-off to `ShareVideoDialog` —
built over the shared URL/snippet helpers in `lib/prompt-share.ts`. Both callers
open it: the header/row share action (`PromptActionMenu`, now just a trigger —
it used to be a dropdown of three disconnected actions) and the post-publish
callout in `PerformanceDetailPanel`. Publishing now routes to
`/?tab=prompts&promptId=<id>&share=1` — the new prompt's own detail pane, leading
with "Share this prompt" — instead of `/dashboard`, which redirected to `/` and
landed on the Replies tab. `share` is one-shot: `PerformanceTab` strips it from
the URL on mount so a refresh doesn't re-suggest sharing.

The callout is **inline, not an auto-opened modal**: on mobile the detail pane is
itself sliding in over the list, and a dialog landing on top of that transition
reads as an interruption.

**Latent bug found and fixed on the same path.** `PerformanceTab` derived its
selection from the prompts *list* alone, so a deep-linked prompt missing from that
read left the pane on "Select a prompt" — even though `useDashboardData` had
already fetched it (`['prompt', id]`, `enabled` precisely when the id isn't in the
list). The request went out and the result was discarded. Pre-existing for any
`?promptId=` deep link; load-bearing now, because a just-created prompt can miss
the list read it races and that's exactly when the pane carries the callout.

Editorial typography (`EditorialDisplay` / `EditorialLede` / `EditorialMeta`) is
reused from `embed-ui` on `/prompts/new`. These are register-agnostic components,
so they resolve to the workspace register — apps/web still never adopts
`.theme-editorial` (`specs/design-system-public.md` § 1).

An in-dot `RECORD` label (echoing the public page's `LISTEN` / `REPLY`) was built
and **removed after looking at it**: those labels disambiguate *two* dots, and this
screen has one whose caption already carries live state. In place it duplicated the
caption at rest, went stale during the recording phase, and sat exactly where
`CaptureSweep` animates. Re-add via `DotMark`'s existing `label` prop if the brand
echo is ever wanted.

---

## Deferred Migrations

### People enrichment split — `[doc-only]`

**Spec:** `specs/archive/people-enrichment-split.md`. Design complete; the
storage + per-target notes/merge routes shipped on the BFF at
`/api/v1/people/*` (2026-07-25). What is still deferred is the *cross-device*
half: bulk list/delta pull and the hashed discovery directory.

**Trigger:** first request for cross-device person-identity merging, or "mark @bob
and +1234 as the same person."

### Mobile CRM/`people` + phone-OTP sharing — superseded by the rebuild — `[doc-only]`

The Expo app (`apps/mobile`) was removed 2026-06, so the entries formerly here no
longer point at code that exists. Both are subsumed by the greenfield rebuild
([`specs/future/mobile-app.md`](../specs/future/mobile-app.md) § 3, § 5, § 7),
which owns contacts/CRM via an op-sqlite local mirror synced against the BFF's
`/api/v1/people/*` and designs auth fresh rather than sharing web components.

**One carry-over for when the rebuild starts:** lift the pure `formatPhone` /
`formatPhoneDisplay` helpers (`apps/web/src/lib/phone-format.ts`) into a
`packages/*` module so web and a future native client can share them — the only
realistically shareable auth piece.

---

## Deferred Features

### Reply read-state — mark-unread — ✅ fixed 2026-08-05

Raised 2026-07-25 while wiring the web mark-read path (finding **R2** in
`docs/ux-audit-2026-07.md`); closed 2026-08-05.

**What was wrong.** `POST /api/v1/replies/{postId}/read` set `readAt` on the
reply's enrichment doc and the composed view derived `isRead` from it
(`composed-reply-view.ts:81`), but nothing could clear it. Since the inbox marks
a reply read *on selection*, read-state was a real user-visible property and a
one-way one: a misclick permanently cleared the unread flag, the **Unread** view
filter could only ever shrink, and the web side deliberately shipped no undo
rather than a control that couldn't work.

**How it was fixed.** Three pieces:

1. **The port learned to clear a field.** `ReplyAppEnrichmentUpdate` is now
   three-state — omit (leave alone), set, or `null` (clear). The Firebase
   binding maps `null` to `FieldValue.delete()`. Storing a literal null would
   have read back correctly (the record schema declares `readAt` nullable) but
   leaves docs carrying dead keys and makes `readAt` present-but-null, which any
   future `orderBy('readAt')` would then match. Deleting the key keeps "never
   read" and "marked unread" the same stored state, which is what the composed
   view already assumed. Only schema-nullable fields are clearable — today
   `readAt` and `status`.
2. **`DELETE /api/v1/replies/{postId}/read`**, same author-tier guard as the
   POST it reverses (the replier authored the reply, but the *recipient* owns
   read-state). Idempotent.
3. **Web: "Mark unread"** in the row action menu, shown only on a read reply.
   `applyReplyReadToCaches` took an `isRead` parameter rather than growing a
   twin. The two directions are deliberately asymmetric: mark-read is implicit
   and fire-and-forget (no toast — the user didn't ask for it), mark-unread is
   explicit, so it rolls the row back and toasts on failure.

One trap worth remembering: `markUnread` keeps the reply in `useReplyRead`'s
session guard. The reply is usually still selected, and `RepliesTab` re-runs its
mark-on-select effect the moment the optimistic patch produces a new cached
object — without the guard the auto-mark would immediately undo the user's undo.
Pinned by a test.

### Reply deletion — no delete path exists at any tier — `[issue]`

Raised 2026-07-25 while fixing finding **R6** in `docs/ux-audit-2026-07.md`.
**Flag this for the BFF audit** alongside the read-state gap above.

`apps/web` shipped a Delete action on replies in two places (the row action menu
and the detail-panel header) that **could never have worked**. Both fired
`PATCH /api/v1/replies/{postId}/status` with `{ status: 'deleted' }`, but the
route's request schema is `z.enum(['live', 'archived'])`
(`apps/vox-pop-api/src/adapters/inbound/rest/replies.ts`) — so every attempt was
rejected at validation with a 400. There is an existing BFF test,
`'400s an invalid status without checking ownership'`, that pins exactly this.

The user-visible result: the row vanished optimistically, the request 400'd, the
rollback put it back, and a generic "Failed to update reply status" toast
appeared. Nothing was ever deleted.

**Resolved on the web side by removing the action**, not by adding a confirm
dialog or an undo toast — both would have been guarding a no-op. Archive is the
real triage action: it hides the reply from the default inbox and is reversible.
The client-side status union is now `'live' | 'archived'` end to end
(`use-reply-status.ts`, `reply-cache.ts`, and the `onStatusChange` prop chain).

**What real deletion would need.** Note that `ReplyRecord.status` in
`packages/shared/types/records.ts` still admits `'deleted'` — the schema has
always had room for it; nothing writes it. Two separate decisions:

1. **Soft delete (app tier, cheap).** Widen the status route's enum, and make
   the list/search filters exclude `'deleted'` *including* under `status=all`,
   which would otherwise leak deleted replies into the All view. Worth noting
   the outcome is behaviourally identical to Archive, which is why this wasn't
   done — it would be a second name for an existing feature.
2. **Real deletion (platform tier).** Actually destroying the audio means
   deleting the Antiphony post, which lives in the `bbthorson/antiphony` repo
   and has no app-tier equivalent. If creators need "purge this recording from
   my account" — a plausible ask for spam or abusive voicemail — that's a
   platform lexicon/API change first, and the app-tier UI (with the confirm or
   undo affordance R6 originally asked for) second.

The dead `BulkActionBar.tsx` also carries an `onDelete` prop wired to nothing;
it is unreferenced entirely and tracked separately as dead code in the UX audit.

### Data export — promised in the privacy policy, doesn't exist — `[issue]`

Raised 2026-07-28 during the `apps/marketing` copy audit. **Two separable
problems: a compliance-shaped gap (no bulk export) and a workflow-shaped one
(the per-reply download is raw browser output).** The marketing copy is being
scoped down to what's true in that same pass — this entry tracks the *product*
work, not the copy.

**Nothing exports.** There is no export UI in `SettingsForm.tsx` (it has account
deletion at :856 and nothing else of this shape) and no export route on the BFF.
Bulk export is reportedly in progress (Brad, 2026-07-28); this entry is here so
the promise/implementation gap is recorded rather than rediscovered.

Four surfaces currently claim it, and they are not equally severe:

- **`apps/marketing/src/app/privacy/page.tsx`** — *"You can download your data
  through the dashboard."* This is the one that matters: a data-access promise in
  a published privacy policy that the product cannot honor. Being rewritten in
  the copy pass to describe deletion + per-reply download; it should be restored
  to the stronger claim once export ships.
- `landingCopy.ts` FAQ — "download all your audio files and listener data anytime"
- `helpCopy.ts` listener-crm — "export your audio and listener data any time"
- `helpCopy.ts` account-and-billing — "export your data … from Settings"

**The per-reply download works but hands back raw recorder output.**
`ReplyDetailPanel.tsx:193` is a plain `<a download>` pointed at
`enhancedAudioUrl || record.audioUrl` — the stored object, whatever the browser
produced. `use-audio-recorder.ts:40-43` records `audio/webm` and falls back to
`audio/mp4` on Safari, and **nothing transcodes on the serving path** (the only
ffmpeg in the tree is `functions/src/services/videoService.ts`, which renders
waveform videos).

Why that's load-bearing rather than cosmetic: WebM/Opus does not import natively
into Premiere, Pro Tools, or Logic. It's fine in Descript, Audacity, and Reaper.
So "download the reply and drop it into your edit" — which is becoming the
*primary* portability story now that the open-source framing is dropped (Vox Pop
is not open source; see § Positioning below) — is true for roughly half the
market and a conversion chore for the half with pro-podcast budgets. The download
also carries no meaningful filename, since it resolves to a raw storage URL.

**What it needs, in dependency order:**

1. **Transcode + name on download** — serve mp3 or wav with a real filename
   (`show-prompt-replier.mp3`). Contained: it's a new path on a codebase that
   already runs ffmpeg in `functions/`, and it unlocks the strong version of the
   editor hand-off claim. Cheaper than bulk export and worth more to a creator.
2. **Bulk export — DECIDED 2026-08-05 (product owner): audio only.** The scope
   question ("audio only, or audio + the listener CRM — contacts, notes, tags,
   reply history?") is settled in favor of the workflow story: ship the
   recordings, properly named and transcoded. **Listener-CRM export is a
   deliberate later addition, not a drop** — record it here when it's picked up.
   Consequence for (3): the privacy policy can only be restored to a claim about
   *audio* download; the CRM half of "download your data" stays out of the copy
   until the CRM export lands.
3. **Restore the copy** on the four surfaces above once (2) ships — scoped to
   audio, per the decision in (2).

**Positioning context (2026-07-28, product owner):** Vox Pop is **not** open
source — the audio-storage layer was spun out as Antiphony (open source,
`docs.antiphony.dev`), and open-sourcing the Vox Pop apps is a long-term goal,
not a current fact. RSS is not planned for a while. A public API is coming but
the internal API was significantly reworked and the docs need a rewrite. The
marketing site's `/open` page is being **dropped** rather than rewritten, since
its audience is developers who can't be served yet; it comes back when the public
API and its docs exist. This matters here because it's what promotes data
portability from a nice-to-have into the load-bearing no-lock-in story.

### Org-scoped prompts — the `orgId` post facet is never written or queryable — `[issue]`

Raised 2026-07-26 during the BFF audit, while repairing the two org routes that
had been proxying to Antiphony (see below for why they were broken).

**The intended model** (confirmed with Brad, 2026-07-26): a post is always
authored **by** the individual who recorded it, but may be created **under** an
org the author belongs to, and is then visible to that org's other members — so
relationships can be tracked across the org rather than per-person.

The storage facet for exactly this already exists. `AudioPostRecordSchema`
(`packages/shared/types/audio.ts`) carries `orgId: z.string().nullable().optional()`,
documented as *"Optional org context (facet)"* — a storage-indexed field that is
deliberately **not** part of the public lexicon, alongside `originAppId` and
`authorId`.

**Two things block it, and neither is in this repo's app tier:**

1. **Nothing writes the facet.** `CreateAudioPostRequestSchema` has no `orgId`
   field, and no BFF write path sets one. Every post in existence has an empty
   facet, so even a perfect read would return nothing.
2. **Nothing can query it.** Antiphony's `GET /api/v1/posts` accepts only
   `kind` / `rootAuthor` / `limit` / `cursor` (verified 2026-07-17; the same
   constraint is documented in `replies.ts` for the app-layer reply filters).
   There is no `?orgId=` filter to call, so the read cannot be expressed.

(2) is a change in **`bbthorson/antiphony`** and gates the whole feature. (1) is
a small BFF + codec change that is pointless before (2) lands.

**What ships in the meantime.** Both org routes are served natively and degrade
honestly rather than failing:

- `GET /api/v1/organizations/{orgId}/prompts` — org-membership gate (403 for
  non-members) plus the **viewer's own** prompts. Useful, not org-wide.
- `GET /api/v1/organizations/slug/{slug}/profile` — the org, with `prompts: []`.

Both carry the rationale inline. Widening either is a query change once the
upstream filter exists — the membership gate is already the correct gate for the
wider result, so it does not need revisiting.

**Why this was invisible.** Both routes previously proxied to core-api; when that
was deleted (Stream 4 E2) the proxy was re-pointed at Antiphony along with
everything else — but organizations are a Vox Pop app construct and Antiphony has
no organizations surface at all, so both calls could only fail. Their tests
mocked `proxyGetToAntiphony`, which asserts the path the BFF *sends* and never
that anything serves it. Two real outages hid behind green tests:

- **The dashboard crashed** for any user with an active org. `getPromptsForOrgContext`
  reads without `allowNull`, so `getJson` threw, and the throw reached an
  un-caught `Promise.all` in `apps/web/src/app/(dashboard)/page.tsx`.
- **Every org profile page 404'd silently.** The proxy 404'd, `allowNull` mapped
  that to `null`, and `apps/public`'s `[handle]` page called `notFound()` — a real
  org rendering as "not found", indistinguishable from a bad slug.

Both fixed 2026-07-26. The lesson worth keeping: a mocked proxy client tests the
request, never the contract. Where a route's whole job is to relay, the mock
asserts nothing about whether the other end exists.

### Per-caller voicemail greetings (caller → prompt routing) — `[doc-only]`

Owner-facing feature (Brad, 2026-07-24 — floated, not yet scheduled): assign a
specific prompt to a specific caller number or group, so different callers get
different voicemail greetings — the per-contact-greeting behavior Google Voice
had. **Interpretation A is the decided one:** per-caller *prompt selection*, NOT
a greeting-audio field decoupled from the prompt. (Interpretation B — a distinct
greeting overlaid on one shared box — was considered and rejected: A files the
reply under the chosen prompt and reuses the whole model.)

**Why it's cheap:** the greeting a caller hears already *is* the selected
prompt's own audio (`ivr-service.ts` plays `routing.default.audioUrl`). So
"unique greeting" already equals "different prompt" — this is a *routing/
selection* feature, no new greeting media.

**The two real changes (everything else exists):**
- **Resolve the caller's number at the greeting step.** Today `resolveCallerUid`
  runs only at recording-complete; the number is on the inbound webhook, so
  moving the lookup earlier into `handleIncomingCall` is data plumbing, not a new
  capability. Withheld caller-ID (`guest_sip`) can't be personalized → correctly
  falls to the default.
- **A per-caller override map, consulted before the owner default.** Hold it on
  the owner's `user_app_state/{uid}.voicemail` doc (e.g. `callerOverrides:
  Record<E164, postId>`), mirroring the exact single-doc-point-read rationale the
  existing `extensions` map already documents in
  `outbound/firebase/voicemail-routing.ts`. Reuse the `assertOwnedPrompt` guard
  the extension writes use.

**Touch list:** storage map (`voicemail-routing.ts`) · resolution
(`system-voicemail.ts`) · early caller-resolve + override lookup
(`ivr-service.ts:handleIncomingCall`) · write routes (`voicemail-config.ts`) ·
shared schema · settings UI.

**Open decisions before build:** precedence (caller-override > group > default);
whether a personalized caller still sees the DTMF extension menu (probably yes —
the override only changes the default they land on); E.164 normalization must
match what `resolveCallerUid` / `by-phone` use, or overrides silently miss.

**Groups:** short-term a flat `groupId → { members[], postId }` map on the same
doc is simplest and testable now; the coherent long-term home is the **People**
model (`people/{ownerUid}/items/{personUid}` already resolves phone→person) as a
CRM-tag concept, which ties into the people-enrichment work now on the BFF.

**Trigger:** telephony live end-to-end first (see § Telephony launch checklist) —
this is a routing refinement on top of a working voicemail path, not part of the
launch itself.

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

### Dot playback dropped seek, speed, and elapsed time — `[issue]`

Found 2026-07-28 during a dead-code sweep, by comparing the orphaned
`apps/web/src/components/audio/AudioPlayer.tsx` against the `ListenDot` that
superseded it. **This is a real regression, not an artifact of the dead file** —
it applies to every playback surface shipping today.

`ListenDot` (`packages/embed-ui/src/components/ListenDot.tsx`) is a play/pause
affordance shaped like a dot. It renders a conic-gradient progress sweep, but
that element is `pointer-events-none` — so **there is no seek at all**, by mouse
or keyboard. There is also no playback-speed control and no elapsed/total time
readout. The only interactive element is one play/pause `<button>`.

The player it replaced had all three, plus keyboard-accessible scrubbing:
`role="slider"` with `aria-valuemin`/`valuemax`/`valuenow`/`valuetext`, and
Arrow/Home/End/Space handlers wired to WaveSurfer `skip`/`seekTo`. It also
registered `seekbackward`/`seekforward` MediaSession actions (±15s); `ListenDot`
registers only `play`/`pause`/`seekto`, so hardware media keys can't skip either.

**Why it went unnoticed:** the `DotMark`/`ListenDot` unification (`deffc336`)
was framed as a visual convergence with the public pages, and the transport
features weren't in the diff — the old player stayed in the tree behind a
`next/dynamic` wrapper, so nothing looked deleted. Its last consumer
(`ReplyInteractiveFeed`) was removed 2026-07-17 in #738 and the wrapper +
player were deleted 2026-07-28 as unreachable.

**Impact scales with clip length.** Fine for a 20-second reply; for a multi-minute
voicemail there is no way to skip forward, resume from the middle, or see how long
it runs. Non-sighted and keyboard-only users have no playback control beyond
play/pause.

**Direction decided (Brad, 2026-07-28): build it into the dot, don't restore a
conventional player.** The dot is the product differentiator, so scrubbing should
become a **rotary drag — the dot as a DJ pad** (turntable-style), rather than a
scrub bar bolted alongside it. Not scheduled; recorded so the next session builds
toward it instead of re-adding a transport bar.

**What that implies for implementation.** None of the deleted player's seek code
would have helped, which is why keeping it was rejected: its seeking was
WaveSurfer calls (`ws.skip`/`seekTo`/`setTime`) against a linear horizontal axis,
while `ListenDot` uses a plain `Audio` element where seeking is `currentTime = x`.
A rotary control is different math again — pointer angle via `atan2`, wrap
handling across the 12-o'clock seam, pointer capture so the drag survives leaving
the circle — and belongs in `packages/embed-ui` beside `ListenDot` /
`HairlineRipple` / `CaptureSweep`, whose conic-gradient progress sweep is the
thing being dragged.

**Carry the a11y contract forward, since it's the part that doesn't rebuild
itself.** `role="slider"` is value-based, not geometry-based, so a knob is still a
slider to a screen reader. Reproduce: `aria-valuemin`/`valuemax`/`valuenow`, an
`aria-valuetext` reading `"1:04 of 3:20"`, and a keyboard map (arrows nudge ±5s,
Home/End jump to start/end) so the pad isn't pointer-only. Speed control and the
elapsed/total readout are separate decisions and need no rotary work.

**Small live bug on the same file — fixed 2026-08-05.** `togglePlayback` did
`await audio.play()` with no `.catch()`, called directly from `onClick`, so a
rejected play (autoplay policy, network failure, decode error) became an
unhandled rejection and a dead button. It now catches, keeps the dot idle, and
renders a `role="status"` message below the dot; pressing again retries (the
`aria-label` switches to "Retry playing prompt audio"). `AbortError` — a play
superseded by a newer load — is treated as benign and stays invisible. The
MediaSession `play` handler had the same `void current.play()` hazard and now
only claims `playbackState = 'playing'` once the promise resolves, so the
lockscreen can't advertise a track that never started.

Not the old player's full error state: there's no distinct retry *control*, and
`packages/embed-ui` has no test runner, so this is unit-untested. Both fold into
§ Dot convergence, which is where that package earns a test setup.

### `ListenDot` / `ReplyDot` convergence — `[issue]`

Raised by Brad 2026-07-28 ("they should be extremely similar — they share
components"). Confirmed: the *primitives* are shared correctly, but three real
duplications sit on top.

**What's already shared, and working:** both pull `HairlineRipple`,
`useContainerSize`, the `../motion` presets, and `useReducedMotion`.
`HairlineRipple` has a clean dual interface — `ListenDot` drives it with
pre-computed `peaks` + `progress` (playback), `ReplyDot` with a live `analyser`
node (recording). That seam is the pattern working; don't disturb it.

**1. `ReplyDot`'s review phase re-implements `ListenDot`.** It carries its own
`audioPlaybackRef` / `isPlayingBack` / `handlePlayback`
(`ReplyDot.tsx:175–176, 271–287`) — a second play/pause-a-blob-in-a-circle with
no progress indication and no ripple, plus teardown duplicated across
`handleDiscard` and the unmount effect. Counting the now-deleted `AudioPlayer`,
audio playback was implemented **three times** in this repo. The review-phase
control is exactly what `ListenDot` does minus `peaks`; the likely fix is
`ListenDot` growing an optional blob/`audioUrl`-without-peaks mode and `ReplyDot`
rendering it.

**2. Asymmetric `DotMark` ownership.** `ReplyDot` renders its own `DotMark` (14
references); `ListenDot` renders none (0), so callers wrap it manually — 3 of its
4 call sites repeat `<DotMark variant="filled" tone="primary" className="w-40 h-40">`
(`ReplyDetailPanel.tsx:180`, `PerformanceDetailPanel.tsx:222`,
`EmbedPrompt.tsx:92`). `ReplyDot` has a good reason (its review flank buttons must
escape `DotMark`'s `overflow-hidden`), but the result is two sibling components
with opposite contracts and duplicated sizing config at every call site.

**3. Sizing drift.** Both carry "Bug 4" comments from the same sizing pass and
landed on different numbers: `ListenDot` uses 64px icons with an `ml-2`
optical-centering hack for Lucide's `Play` centroid; `ReplyDot` uses 80px buttons
with 36px icons, and its review play button is 64px with `ml-0.5`.

**Prerequisite for any of this:** `w-full` is not a safe way to size these
components — they own their own `DotMark` behind auto-width wrappers, which is
what caused the #4b `CaptureSweep` occlusion. Size with explicit lengths.

**Note on tooling:** none of this is findable by `knip` (see `npm run deadcode`) —
both components are live and imported. Dead-code detection finds *unreachable*
files, not *duplicated logic*.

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
| 2 | ~~**Identity-merge deployable threshold** — When does `apps/relationships/` earn its own service?~~ **Answered 2026-07-25:** it doesn't. The extracted service was never deployed and folded into the BFF; CRM meets none of the § 5 extraction heuristics. | `specs/data-separation.md` § Where it lives |
| 3 | **Embed widget Phase 2–4** — Snippet generator, OAuth popup, AT Proto sign-in. When do these get prioritized? | `specs/drafts/embed-widget-carve-out.md` |
| 4 | **API gateway** — Programmatic POST access: direct on the BFF or build `apps/api-gateway/`? | `specs/data-separation.md` § 13 |
| 5 | **Partial enrichment failure** — Serve `partial-with-null` or `500` when a tier-2 enrichment read fails? | `specs/data-separation.md` § 13 |
| 6 | **Auth adapter swap mid-session** — Can the adapter change while a session is live? | `specs/auth-architecture.md` § Future Work |
| 7 | **Route consolidation** — Move `/settings` + `/prompts/new` from `(focus)` into `/dashboard/*`? Semantically cleaner, BUT any shift MUST preserve the 2026-06-04 hard auth boundary (heavy Firebase SDK off anonymous routes) — see Recorded decisions. Don't move `/onboard` (pre-auth route). *(2026-07-26: `/prompts/new` now exits into `/?tab=prompts&promptId=…`, so the create flow already terminates inside the dashboard — the seam is only on the way in. Still not a reason to move it; the auth boundary is the whole point of the group.)* | this doc + `docs/README.md` |
| 8 | **Schema distribution + model-ownership enforcement** — How should the canonical data model reach each consumer, and how do we enforce that only the platform authors it? | this doc; `specs/data-separation.md` |

> **#8 detail — shared package vs generated-from-OpenAPI.** The runtime split is
> done (`apps/web` is a pure HTTP client and cannot write canonical data) and
> schema *authorship* is effectively platform-owned — `apps/web` consumes
> `@vox-pop/shared` almost entirely as type-only View imports and never defines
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

- **Video: app-tier, permanently — Antiphony is waveform-only (2026-07-21, product
  owner).** Antiphony will **never** produce video; it only ever computes the
  waveform, and turning that waveform into a visualization is an app-tier concern.
  There is no video-vs-platform split question. The existing app-tier implementation
  (`functions/src/services/videoService.ts` + `callable/generateVideo.ts` →
  `generateSocialVideo`, wired from `apps/web` `use-video-generation.ts`) already
  matches this and stays. Optional, non-blocking follow-on: render the visualization
  from `embed.waveform` instead of re-analyzing raw audio with FFmpeg `showwaves`.
  This was the **last open product decision** in the registry; the product-gated tier
  is now empty. See § #8b.

- **Prompts → Bluesky publishing: DROPPED (2026-07-21, product owner).** Posting
  prompts to a PDS shipped as the Phase 4c MVP (PR #509) and was deleted in
  Stream 4 (route in F7 A2 pt.2; `profileRecordToLexicon` + `packages/core` in E2).
  It will **not** be rebuilt. Prompt distribution is a per-prompt **share button /
  URL** (the outbound-channel decision from the settings-simplification session —
  see `specs/channels.md` + the `settings-channels-simplification` memory), so a
  PDS *prompt* record adds nothing over sharing the canonical link. Confirmed no
  residual code (`grep publish-prompt` → nothing).
  **The share button this decision leans on now exists** as of 2026-07-26 —
  `SharePromptDialog` (§ #4b): canonical link, embed snippet, share video, opened
  from every prompt surface and from the post-publish landing. Outbound
  distribution is done; nothing here is waiting on it.
  **No AT Protocol publishing of any kind is planned** — profile publishing (3c) was dropped the same day (the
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
