---
status: active
last_validated: 2026-10-06
---

# Tech Debt and Architecture Drift

Living registry of code-theory drift, deferred migrations, and open design
questions. **This is the single source of truth for "what's left."** Update it
when items are resolved or newly discovered.

**Resolved items live in
[`docs/archive/tech-debt-resolved-2026H1.md`](archive/tech-debt-resolved-2026H1.md)**,
which carries an item-number index (#1, #3–#15, Drift #2/#4/#5/#6) so code
comments citing them still land somewhere useful. This file holds **only open
work**. Move things out when they close — the registry stopped being readable
once it hit 1,650 lines, 85% of which was archaeology, and drifted back toward
that the moment a batch of closes was left in place.

## Triage tags

- **`[issue]`** — actionable backlog; a candidate for a tracked issue.
- **`[doc-only]`** — a recorded decision, an open design question, or a deferral
  gated on a product trigger ("when billing lands", "first request for
  cross-device merge"). Stays in this doc; do **not** open an issue until its
  trigger fires.

---

## What's open

> ✅ **The GitHub Actions outage is over (closed 2026-09-13).** This banner used
> to say Actions was failing repo-wide on an exhausted monthly allowance, with
> `build` and the Cloudflare mirror jobs dying in 2–3 seconds and no retrievable
> logs. The allowance reset as predicted: ci.yml has been running and passing on
> `master` throughout September — verified against run `34409268865` (2026-09-09,
> `success`, `master`), and ~30 PRs have merged since 2026-09-01, which the
> ruleset's four required checks would not have allowed otherwise. **Treat a red
> Actions check as a real signal again.**
>
> ⚠️ **One paragraph of it is worth keeping, because it is not about billing.**
> A stale `node_modules` makes a local check lie, and the failure looks nothing
> like an install problem: on 2026-08-31 the tree had `typescript@5.9.3` while
> all 13 workspaces declare `^6.0.3` (npm marked it `invalid` in every one), and
> `npm run typecheck` failed at `packages/shared/tsconfig.json:21` with
> `TS5103: Invalid value for '--ignoreDeprecations'` — that key is `"6.0"`, which
> only TS 6 accepts. Every downstream workspace then failed with phantom
> `TS2307: Cannot find module '@vox-pop/brand-ui'` errors, because the dts build
> that produces those types had died. **The lockfile was already correct**, so
> `npm install` fixed it and changed nothing. Run it before trusting a local red.


> ✅ **Drift #10 — RESOLVED 2026-08-17**, same day it was found. Audio is reachable
> again; all 8 production replies now carry a playback URL. Kept in this file
> rather than archived because **the fix took two commands, not one**, and the
> reason is a trap worth reading before any future Cloud Run env-var change — see
> that row.
>
> ✅ **Drift #9 — the provider it was about no longer exists (2026-08-20).**
> Named mp3 downloads **work** — `format: 'mp3'`, a real mp3, filename applied —
> verified in production 2026-08-18 after Antiphony's transcode service deployed
> and `ANTIPHONY_RENDITIONS=true` was set on `vox-pop-api`.
>
> The **telephony** half was blocked on gate 2 — the IP-keyed rate limit on
> Antiphony's audio route, which now governs an ffmpeg run and would have been
> shared across Twilio's small IP pool. **Antiphony cleared it at the source:** the
> route keys that limit on `(objectPath, format)` and puts a loose IP-keyed
> aggregate (1200/min) above it, confirmed in the deployed sha `b119795`. So
> `"ANTIPHONY_RENDITIONS": "true"` is committed in `apps/telephony/wrangler.jsonc`
> and deployed — `telephony.voxpop.audio/health` reports the master sha carrying it.
>
> **The row closes structurally rather than by observation.** `apps/audio-rendition`
> and its Cloud Run service are **deleted** (#914, and the fallback plumbing removed
> from both deployables on 2026-08-20), so the misbehaving allowlist this row is
> about is gone, and there is no longer a provider to fall back *to*. The old tell —
> `HEAD → 400 [audioRendition] rejected source` in that service's logs — can no
> longer be emitted by anything.
>
> ⚠️ **What is still unobserved: a real inbound call playing the owner's audio.**
> Every earlier status in this row that was stated rather than observed turned out
> wrong twice, so this is worth saying plainly — the code path is now the only one
> that exists, but nobody has heard it work. The new failure mode is not a fallback
> to the wrong provider; it is `buildRenditionUrl` returning null and the IVR
> speaking the title. Rollback is a second commit and deploy, not one command.
>
> Both were found while writing the 4f retirement runbook. #10 came from doing the
> authenticated read that #9's write-up flagged as its one unverified link.

> **Audited against the tree 2026-09-13** (33 commits since the last pass,
> covering `@antiphony/shared` adoption, prompt-reach phase 1, and the CI/CD
> hardening run of #941–#956). **No row closed** — every open item was
> re-verified against source and still stands. **What changed is coverage and
> citations:** one row added (§ The `analytics` rollup, below — a shipped view
> field that nothing populates, and the registry had no entry for it at all),
> one added as parked (§ Prompt reach phases 2–4), § Org-scoped prompts lost the
> premise its "the facet already exists" argument rested on, § Data export was
> internally contradicting itself about one copy string, and **five citations
> now point at things that do not exist** — `specs/data-separation.md § 13`
> (that spec has 8 sections) under Open Design Questions #1/#4/#5, its
> "§ Where it lives" under #2, and `apphosting.yaml` under § Loading paradigm.
>
> **The pattern this time is different from 2026-08-31's, and worth naming.**
> Last pass, a migration closed rows sideways. This pass, nothing closed —
> instead the *reasons* rotted while the work stayed real, and a whole class of
> debt (a schema field promising data no code writes) had never been written
> down because it shipped as part of a spec that tracked it internally. **A spec
> that tracks its own leftovers is not a substitute for a row here**; specs get
> archived when their phase lands, and the leftovers go with them.
>
> **Verified unchanged against source, no edit needed:** § Data export (still no
> bulk-export route or UI anywhere in the repo), § `CallForwardingConfig.tier` →
> `numberKind` (zero occurrences of `numberKind` in the tree — the rename has
> not started), § Mobile telephony ports (all four facts re-checked), § Local
> dev identity vs. seed data (`antiphony-stub.ts` still documents the same id
> contract and `DEV_USER`, so the contradiction that makes it worth
> investigating survives #912's move to Postgres), § Mobile audio player vs. the
> Dot (`AudioPlayer.tsx` is still 140 lines of linear-track player), § People
> enrichment split (`crm-wire.ts:22` still says there is "**no
> `crm_enrichment_mirror` pull at all**"), § Per-caller voicemail greetings
> (`resolveCallerUid` still runs only at `:462`, not in `handleIncomingCall` at
> `:272`), § Social share video, and the three billing-triggered rows — § Org
> tier billing reconciliation (code side only — the `free` default is in place
> at `packages/hosted/services/organizations.ts`; whether pre-flip orgs still
> carry `business` is not observable from this repo, so that half stays
> `[backfill-pending]` on the same terms as before), § AI enrichment backfill,
> and § The upsell links to a plan nobody can buy (`plans.ts` still has
> `creator_pro` at `price: null`, `comingSoon: true`, `ctaHref: null`).

> **Four directional inputs landed the same day (Brad, 2026-09-13)**, after the
> audit above. None is an implementation request; all four are recorded where
> they belong rather than here:
>
> 1. **AI features should use Cloudflare's model selector** → new row,
>    § Gemini → Cloudflare's model selector. **Resolved to Workers AI the same
>    day**, with the AI-Gateway-composability question explicitly left open
>    rather than assumed either way, plus an admin-tracking requirement that
>    turns out to be mostly built already.
> 2. **Orgs might be AT Protocol "spaces"** → raised and **resolved the same
>    day**: spaces not adopted now, and **the prompt stays public** — now a
>    stated invariant in `specs/organizations.md` § 1, not an inherited
>    assumption. § Org-scoped prompts is unblocked, at the reading that needs no
>    protocol change.
> 3. **Bulk export could be API-only** → § Data export step 2. The most useful
>    of the four: it can *dissolve* that row's hardest question rather than
>    answer it.
> 4. **`apphosting.yaml` should be gone** → it is, and has been. But checking
>    turned up ~19 surviving references to the world it belonged to, three
>    present-tense wrong, which **widened** § Code and config that assert a
>    retired architecture from three comments to a real row — and then **closed
>    it**, 16 corrections across 9 files.
>
> **#4 is the one to generalize.** The artifact was deleted; the architecture it
> encoded was not retired. That gap is invisible to grep-for-the-filename and
> visible only to someone re-reading the tree — which is the same lesson as
> 2026-08-31's, arriving from the opposite direction.

> **Audited against the tree 2026-08-31** (the first re-validation since
> 2026-08-11, across ~40 commits including the whole Firebase→Cloudflare
> migration). **Two rows closed as dead** — Drift #1 and § Orphaned
> `otp_sessions`, both because the thing they described was deleted rather than
> fixed. **Four rows kept their work but lost their stated reason:** § Next 15 → 16
> (no longer attacker-reachable), § `numberKind` (no Firestore index to migrate),
> § Astro 5 → 7 (the blocker is the Cloudflare *adapter*, not Astro or Tailwind,
> and it never applied to `apps/embed` at all), and § Mobile telephony ports (no
> emulator to collide with). Everything below reflects that pass; the older
> narration is kept where the reasoning still teaches something.

Twelve rows, verified against prod or source on 2026-08-05, with § Data export
re-verified 2026-08-06 (step 1 shipped; its copy-severity claims turned out to be
stale — see that section), one row added 2026-08-08 by the dependency-audit
triage, **Drift #8 added 2026-08-09** — the `apps/web` counterpart to the
Drift #7 boundary, found while auditing whether an ORM would help database
portability (it wouldn't; see § Recorded decisions → *No ORM*) — and **three rows
added 2026-08-10** from a device run of `apps/mobile` on a physical Pixel:
§ Mobile telephony ports, § Local dev identity vs. seed data, and § Mobile audio
player vs. the Dot. The last two came from actually signing in and looking, which
is the only way any of them would have been found. **One row added 2026-08-12**
when credential collapse phase 4 deleted the last code that touched the
`otp_sessions` collection, leaving its documents behind in the deployed project.

**Three rows added 2026-08-13** by the feature-gate consolidation pass — the one
that finally made an account able to reach `creator_pro`. Each is a debt the
pass *created* or *exposed* rather than one it found lying around, which is why
they are logged here and not quietly absorbed: § AI enrichment is never
backfilled on upgrade (the honest cost of gating ingest-side rather than
read-side), § `CallForwardingConfig.tier` → `numberKind` (which
`docs/feature-gates.md` had been citing as tracked here for weeks, with no entry
to cite), and § The upsell links to a plan nobody can buy. The § Org tier
billing reconciliation row was also re-scoped: the bad default is fixed, the
pre-flip backfill is not.

**Drift #7 was opened and closed on 2026-08-06**, along with both items it spun
off. It came from checking Drift #1's assertion that the BFF was clean — which
was false, and had been for months: eight inbound REST handlers held direct
Firestore access. All eight are fixed, the boundary is now ESLint-enforced, and
the two follow-ups (a duplicated phone-OTP provisioning path, and Auth-SDK
ownership) closed the same day. Worth reading as a pattern, not just a fix: the
registry asserted a boundary nobody was checking, so the close added a rule that
checks it.

Five closed 2026-08-06 (Drift #7, phone-OTP dedup, Auth-SDK ownership, dot
convergence, OG images) and moved to
[§ Closed 2026-08-06](archive/tech-debt-resolved-2026H1.md#-closed-2026-08-06).
The closed items that used to sit alongside these went to the archive in the
2026-08-05 pass — see
[§ Moved out 2026-08-05](archive/tech-debt-resolved-2026H1.md#-moved-out-2026-08-05)
if you're looking for one that used to be here.

| # | Item | State | What it actually needs |
|---|------|-------|------------------------|
| — | **Bulk data export** doesn't exist (per-reply download does) | Step 1 **shipped 2026-08-06**; the privacy-policy risk is closed. **Delivery shape 2026-09-13: API-only (leaning)** | Bulk export (audio-only, decided) — API-only may dissolve the "where does the work run" problem entirely, and promotes Open Design Question #4 to blocking; see § Data export |
| — | Dot playback has no seek, speed, or elapsed time | Direction decided (incl. the rotary mapping), not scheduled | The rotary "DJ pad"; 1–2 days on its own. See § Dot playback |
| — | Org-scoped prompts return viewer-scoped/empty content | **Unblocked 2026-08-06**, re-confirmed 2026-09-13: spaces not adopted, and **prompts stay public** (stated invariant) | Phases 1–2 of `specs/organizations.md`: write the app-tier org→post index, then read it. Orgs scope the *relationship data*, not the posts. See § Org-scoped prompts |
| **Drift #8** | `apps/web` reaches Firestore directly in 3 dev/test-only routes | Opened 2026-08-09 — ✅ **closed 2026-08-15** | Done: `dev-login` + `e2e-login` provision through `POST /api/v1/system/dev/users`, `seed` and the admin module are deleted, and the ESLint ban lost all four exemptions. See § Drift #8 |
| — | AT Proto profile import at signup | Optional | One-time seed from the Bluesky profile (3c publish dropped) |
| — | ~~**Next 15 → 16**~~ | Opened 2026-08-08 — ✅ **done 2026-10-04** | All six Next-family lines on 16.3.8 with `@opennextjs/cloudflare` 1.20.8, still building with webpack. Three follow-ups remain: Turbopack, `middleware.ts` → `proxy.ts`, and 14 React Compiler lint findings held at warn. See § Next 15 → 16 |
| — | ~~**Mobile call forwarding is unreachable in local dev** — its base URL is Metro's port~~ | Opened 2026-08-10 — ✅ **closed 2026-10-04** | Done: telephony runs on `:8092` in `dev:stack`, and mobile and web both point at it. See § Mobile telephony ports |
| — | ~~**Signing in as a real AT-Proto identity locally showed seed data**~~ | Observed 2026-08-10 — ✅ **fixed 2026-10-04** | Cause found in the source: mobile's local database was not tied to an account. It now empties when a different uid signs in (`apps/mobile/src/db/account-scope.ts`). Not reproduced on a device. See § Local dev identity vs. seed data |
| — | `apps/mobile` plays audio with its own player, not the **Dot** | Observed 2026-08-10; a known gap, not a regression | Decide whether the Dot is brand-load-bearing on mobile; if so it's a rebuild, not an import. See § Mobile audio player vs. the Dot |
| — | ~~**`otp_sessions` collection still exists in deployed Firestore**~~ | ✅ **Closed 2026-08-31** | Nothing to do: the **Firestore database itself was deleted** (#914), and the collection went with it. See § Orphaned `otp_sessions` collection |
| — | ~~**`PromptView.analytics` declares two fields nothing ever writes**~~ | Opened 2026-09-13 — ✅ **closed 2026-10-04** | Built: aggregated on read from `reply_enrichments` (migration 0011), author reads only, with a gated/pending split the panel renders. **One step left by hand:** run `scripts/backfill-reply-roots.ts` against production, or older replies stay out of the numbers. See § The `analytics` rollup |
| — | **Prompt reach phases 2–4** (listens, the Analytics Engine trend, unfurls) | Phase 1 shipped 2026-09-06 | Parked by design, not blocked. See § Prompt reach phases 2–4 |
| — | **Workers Builds: every branch push builds all five projects** | Opened 2026-09-13 · script landed 2026-09-24 | `scripts/workers-builds-config.mjs` now holds the per-app watch paths and diffs them against Cloudflare (`--apply` writes them); **run it with a token to actually close this row.** Still open by hand: deciding per project whether preview URLs earn a build. Also: `modified_on` is **not** a deploy signal — the version endpoints are. See § Workers Builds |
| — | ~~**Code and config still assert App Hosting is live**~~ | Opened, widened and ✅ **closed 2026-09-13** | Done: 16 corrections across 9 files, zero behaviour change. The inventory is kept — it is what a retired architecture leaves behind. See § Code and config that assert a retired architecture |
| — | **AI features → Workers AI**, plus admin tracking | **DECIDED 2026-09-13** (Workers AI "for now"); unbuilt | Write a second `ReplyScorer`; verify whether AI Gateway composes with Workers AI rather than assuming either way. Admin tracking is mostly built — `AdminPipelineCounts` needs model/cost dimensions, not a new panel. See § Gemini → Cloudflare's model selector |
| — | **Expo SDK 55 drift — dependabot PAUSED for the whole RN/Expo ecosystem** | Opened 2026-09-15; hold is deliberate, **with a release trigger** | ⏰ **When the mobile build is finalised**: pick an SDK, run `npx expo install --fix`, raise everything in one commit, then DELETE the hold in `.github/dependabot.yml`. Two packages are already off-SDK and need reverting or carrying forward. See § Expo SDK 55 drift |
| — | `[doc-only]` tail | Parked | Named triggers; see § Deferred Migrations / § Deferred Features / § Open Design Questions |

### Where to start

The remainder splits by **what unblocks it**. There are **no open product-owner
decisions** as of 2026-08-05 — the last one (bulk-export scope) was answered
2026-07-28, and reply deletion was dropped 2026-08-05 (see § Recorded decisions).

1. **Unblocked engineering — just do it.** Re-ordered 2026-08-31 after an audit
   against the tree; the Cloudflare migration closed or cheapened most of what
   used to be here.

   - **§ Data export → bulk export** is the one substantial piece of product work
     left. Step 1 is fully done (#898 put `Content-Disposition` on the BFF), and
     step 3 is down to a single copy edit. **No bulk-export code exists in this
     repo** — re-confirmed 2026-08-31, no BFF route and no settings UI — despite
     the "in progress" note of 2026-07-28, so confirm where that work lives
     before starting.
   - **§ `CallForwardingConfig.tier` → `numberKind` is now cheap**, and is the
     best value here. Its stated blocker (a Firestore composite-index change plus
     a dual-read window) does not exist any more: it is jsonb in Postgres, so the
     rename is one migration. Rehearse on a Neon branch — it resolves inbound
     calls.
   - ~~**§ Astro 7**~~ — **DONE 2026-08-31.** Closed eight advisories. Read the
     row for the three runtime traps that passed the build and would have
     shipped broken SSR to a surface with no test gate.
   - **§ Next 15 → 16 dropped in priority.** It was "the only *security*-motivated
     row here, and the only audit finding left that touches a deployed artifact
     through an attacker-reachable path." **Neither is true now** — `sharp` is not
     in the Worker bundle, so libvips is out of the request path. It is also now
     gated on `@opennextjs/cloudflare` supporting the target major, which the old
     framing did not account for.
   - § Drift #8 **closed 2026-08-15**, taken opportunistically as Phase C prep for
     the Cloudflare migration exactly as this line suggested. Worth reading for
     what "low priority" hid: two of the three routes turned out to be dead rather
     than merely mislayered, and neither was findable from the registry entry.

   > **The pattern in this pass, worth carrying forward.** Of the rows audited on
   > 2026-08-31, two were dead (Drift #1, `otp_sessions`), one had lost its entire
   > rationale (Next 16), two had lost their stated blocker (numberKind, Astro),
   > and one named an app that has no Astro in it. **None of that was discoverable
   > from the registry** — every one of them was resolved by a migration that
   > closed things sideways, and a registry only learns about sideways closes if
   > someone re-reads it against the tree. This file went 20 days and ~40 commits
   > — including the whole Firebase→Cloudflare migration — between validations.
   > Re-validate after a structural PR, not on a timer.

2. **Nothing is blocked outside this repo any more.** § Org-scoped prompts was
   the last such row; the 2026-08-06 decision that orgs are strictly a Vox Pop
   access construct moves it back into the app tier — see that section.
3. **Parked by decision — don't start without reopening.** § Dot playback (the
   rotary pad) and everything under *Deferred Migrations* / *Deferred Features* /
   *Open Design Questions*. They're correctly deferred. **Drift #1 left this list
   by being deleted** — `functions/` was retired entirely on 2026-08-16 (#887),
   so [#650](https://github.com/bbthorson/vox-pop/issues/650) closed 2026-08-31 as
   obsolete rather than done, exactly as its "don't do this one" recommendation
   predicted. It is
   [in the archive](archive/tech-debt-resolved-2026H1.md#drift-1--direct-firebase-imports-in-functions-outside-the-adapter-layer--closed-2026-08-31-obsolete),
   with a note on the cost of leaving a "don't" open as a backlog item.

> Context for a cold start: the 2026-07-21 session simplified the settings page
> (Bluesky-login / phone-2FA / Call-routing, PR #749) and recorded the channels
> model in `specs/channels.md` + the `settings-channels-simplification` memory.
> The **outbound = share button** decision there is what tipped Prompts → Bluesky
> toward "drop" (§ Recorded decisions).

---

## Architecture Drift (Code ≠ Theory)

### 10. `ANTIPHONY_PUBLIC_BASE_URL` unset — no audio was reachable in production — ✅ closed 2026-08-17

> **Fixed the day it was found.** Verified after: the `[audio-url]` error stopped,
> all 8 replies carry `embed.url`, and the audio serves — `HTTP 200`,
> `audio/mpeg`, 200,664 bytes, `MPEG ADTS layer III 320kbps mono`.
>
> **Kept here rather than archived for the trap in § The fix below** — the obvious
> one-command fix silently did nothing, and the way it reported success is a thing
> to recognise, not rediscover.

**Found 2026-08-17 by authenticated read. Was a live outage of the product's core
feature.**

Antiphony's `0.5.0` CHANGELOG declares `ANTIPHONY_PUBLIC_BASE_URL` **required**:
post views embed a playback URL pointing back at that service, so without it
`audioPlaybackUrl` returns null and *a post carrying audio hydrates with no
`embed` at all* — logging an error per hydration and degrading to "no audio"
rather than failing the request. That degradation is why nothing alerted.

It is not set on the deployed service:

```bash
gcloud run services describe antiphony-core-api --region us-east4 \
  --project antiphony-core --format='value(spec.template.spec.containers[0].env)'
# 14 vars; ANTIPHONY_PUBLIC_BASE_URL is not among them

gcloud logging read \
  'resource.labels.service_name="antiphony-core-api" AND jsonPayload.msg:"audio-url"' \
  --project antiphony-core --freshness=2d --limit=3
# [audio-url] ANTIPHONY_PUBLIC_BASE_URL is unset — post views cannot carry a playable audio URL
```

Observed, not inferred — every check below was run against production:

| Surface | Observed |
|---|---|
| `GET /replies/{id}/download` | **`404 "This reply has no audio to download"`** on a real reply |
| `GET /replies/feed` | 8 replies, **0** carrying any `embed`/audio url |
| `GET /prompts/by-author/{id}` | 3 prompts, **0** carrying an `embed` |
| telephony greeting | `routing.default.audioUrl` is null → TTS speaks the prompt title instead of the creator's recording |
| players (dashboard, public, embed) | nothing to play — the field is absent |

Blobs themselves are fine; this is composition, not storage. Live since
Antiphony's `0.5.0` deploy, **2026-08-16T21:15**.

### The fix — and why it took two commands

⚠️ **A config-only `gcloud run services update` on a traffic-pinned service applies
nothing to serving traffic, and says it succeeded.** This cost a full round trip
and it will do so again.

Scope the lesson correctly: this is about **config-only** updates
(`--update-env-vars` and friends), which create a revision without re-routing. A
`gcloud run deploy` is different — it routes to its own new revision (or pins
deliberately, as the pipeline below did). Do not read this as "pinned services
ignore deploys"; they do not.

Step 1, the obvious one:

```bash
gcloud run services update antiphony-core-api --region us-east4 \
  --project antiphony-core \
  --update-env-vars ANTIPHONY_PUBLIC_BASE_URL=https://api.antiphony.dev
```

It reported `revision [antiphony-core-api-00042-hel] has been deployed and is
serving 100 percent of traffic` — which **reads as confirmation and is the
opposite.** `00042-hel` was the *old* revision, created the previous day and
without the var. The new revision (`00022-zsn`, and note the counter is lower, so
the name is no guide to recency) was created, went `Ready`, and received **0%**.

The cause: the service's traffic was pinned to a named revision rather than
following latest.

```bash
gcloud run services describe antiphony-core-api --region us-east4 \
  --project antiphony-core --format='value(spec.traffic)'
# {'percent': 100, 'revisionName': 'antiphony-core-api-00042-hel'}   ← pinned
# A healthy service reads: {'percent': 100, 'latestRevision': True}
```

Step 2, which actually shipped it:

```bash
gcloud run services update-traffic antiphony-core-api --region us-east4 \
  --project antiphony-core --to-latest
```

**How to tell, without guessing.** `spec.template` is *intent*; the serving
revision is *reality*, and on a pinned service they diverge silently. Check the
revision, never the service:

```bash
gcloud run revisions describe "$(gcloud run services describe <svc> --region <r> \
  --project <p> --format='value(status.traffic[0].revisionName)')" \
  --region <r> --project <p> --format='json(spec.containers[0].env)'
```

Or skip inspection entirely and assert on behaviour — here, that the `[audio-url]`
error stopped firing. That is what caught it: the error kept appearing on the
serving revision *after* a deploy that claimed success.

> **Checked, and the alarming version of this is wrong.** This row first
> speculated that a pinned service ignores every future **image** change too, so
> Antiphony's `deploy.yml` might have been silently no-op'ing. Both halves are
> false, and the truth is more useful:
>
> **The pin was deliberate.** It was the output of a smoke-gated Cloud Run
> pipeline — the job was literally named `build · deploy · smoke · promote`. It
> deployed with `--no-traffic` (hence `serving 0 percent of traffic` in its own
> log), reached the candidate on a `candidate---…` tag, smoke-tested it, and only
> then promoted traffic *to that revision by name*. Pinning is what a canary
> deploy **is**; it was not drift.
>
> So image deploys were never swallowed — each one re-pinned to its own new
> revision, which is why `/health` tracked the newest revision every time
> (`00042-hel`, created 21:15:29, one minute after that pipeline's last success at
> 21:14). What the pin actually strands is a **config-only
> `gcloud run services update`**, which creates a revision and does *not* re-route.
> That is exactly what happened here: an out-of-band env-var change bypassed the
> pipeline that owned the traffic pointer.
>
> ⚠️ **And `--to-latest` was therefore the wrong instinct, though harmless now.**
> It removed a smoke-gate semantic. It is safe only because that pipeline no longer
> exists: `deploy.yml` was rewritten to a **wrangler/Workers** deploy between
> 21:14 and 22:04 on 2026-08-16, and the current file contains **zero** `gcloud run`
> or `update-traffic` references. The pin was a leftover with nothing left to
> maintain it. If the Cloud Run path is ever restored, restore the pin with it, and
> apply config changes through the pipeline (or
> `update-traffic --to-revisions=<new>=100`) rather than around it.
>
> 🔴 **The sharper finding: `antiphony-core-api` currently has no working deploy
> path at all.** The gcloud pipeline was deleted, and its wrangler replacement has
> never authenticated (`CLOUDFLARE_API_TOKEN` empty — runs failed 2026-08-16T22:04
> and 2026-08-17T15:43; the last *successful* deploy of any kind was 21:14 on
> 08-16). That is the concrete reason `api.antiphony.dev` is frozen at `4f07b24`,
> and it is a stronger statement than "a secret is missing": adding the token
> unblocks the **Workers** cutover, not a redeploy of the Cloud Run service.
> Gate 1 of the 4f runbook depends on this being resolved.

Two follow-ups still belong in Antiphony: set the var in its deploy config so a
future deploy cannot drop it, and **assert required vars at startup** instead of
warning per hydration. A required var whose absence merely degrades is exactly how
this survived a day unnoticed.

⚠️ **This un-masked Drift #9**, as predicted — see that row, now confirmed live.

### 9. `apps/audio-rendition` rejects every request it receives — ✅ closed 2026-08-20, the service is deleted — `[issue]`

**Found and reproduced 2026-08-17.** Literal drift: the code's allowlist outlived
the input shape.

> **Status went inferred → masked → confirmed live, all on 2026-08-17.** Worth
> keeping the sequence visible, because two of the three were wrong about
> something:
>
> 1. First written as the live cause of degraded downloads, on an **inferred**
>    premise about the embed URL's shape.
> 2. Corrected to **latent and masked** once the authenticated read showed no post
>    carried an embed at all (Drift #10) — the route 404s before building a
>    rendition URL.
> 3. Now **confirmed live**, with #10 fixed. Nothing about the mechanism was ever
>    wrong; the claims about what users experienced were, twice.

**The premise is no longer inferred.** All 8 production replies carry proxy-shaped
embeds, 0 signed-GCS:

```
https://api.antiphony.dev/api/v1/audio?url=blobs%2Fvoxpop%2Fbafkrei…
```

**And the failure is observed, not predicted** — `vox-pop-api` logs, on a real
download:

```
[rendition] probe failed; download falls back to the raw blob    status: 400
```

`GET /replies/{id}/download` returns `200` with:

```json
{ "url": "https://api.antiphony.dev/api/v1/audio?url=blobs%2Fvoxpop%2F…",
  "filename": "bbthorson-help-me-make-voxpop-amazing-bbthorson.mp3",
  "format": "original" }
```

The filename is composed correctly and then **discarded**: on `original` the
client gets the upstream URL directly, no `/api/v1/media/{token}`, and `download`
on an anchor is ignored cross-origin — so the browser names the file from the URL.
That is precisely the regression step 4e exists to prevent, reached by a route 4e
did not cover.

> One nuance the observed bytes surfaced: this reply's canonical blob is *already*
> a real mp3 (`audio/mpeg`, 320kbps mono — a Twilio voicemail), so `original` costs
> only the **name** here, not the format. Web replies recorded via `MediaRecorder`
> are webm/opus, where it costs both. Do not generalise from one phone-origin
> reply when judging severity.

`parseSourceUrl` accepts only `storage.googleapis.com` with a
`/<bucket>/blobs/<collection>/<cid>` path (`ALLOWED_SOURCE_HOSTS`). Since
Antiphony's contract `0.5.0` deploy (2026-08-16T21:15), `AudioEmbedView.url` is
its **audio proxy** — `https://api.antiphony.dev/api/v1/audio?url=blobs/…` — so
the `src` both consumers pass is a host it refuses, with the blob in a query
parameter rather than a path. Every request returns `400 Invalid src`.

Measured against the deployed revision `e384ea3`, on both `GET` and the `HEAD`
that `isRenditionReady` probes with. Repro in
that app's README, § *It is deployed but no longer serving* (deleted with the service in #914).

**Impact** — both callers fail safe, so it degraded rather than errored, which is
why it needed looking for:

| Consumer | Was | Now |
|---|---|---|
| `vox-pop-api` reply download | `format: 'original'` — correct filename composed then discarded | ✅ **FIXED 2026-08-18** — `format: 'mp3'`, real mp3, filename applied |
| `vox-pop-telephony` greeting | TTS speaks the prompt **title** instead of the creator's recording | ❌ **still open** — flag not flipped, and gate 2 blocks it |

#### ✅ The downloads half is closed — verified in production 2026-08-18

`ANTIPHONY_RENDITIONS=true` is set on the **`vox-pop-api`** Cloud Run service, so
the BFF now asks Antiphony for the rendition instead of the service this row is
about. Confirmed on the serving revision (`vox-pop-api-00103-4vh`), not just the
service spec — the distinction that matters, per Drift #10's trap. That service's
traffic follows `latestRevision: true`, so a config-only update does route.

`GET /replies/{id}/download` end to end, with leg 2 fetched carrying **no
credential at all** — the property mobile's OS download manager depends on:

```
format:  "mp3"                       (was "original")
url:     …/api/v1/media/{token}      (the BFF, not the upstream provider)
bytes:   200  audio/mpeg  43720
disp:    attachment; filename="bbthorson-help-me-make-voxpop-amazing-bbthorson.mp3"
file:    MPEG ADTS, layer III, v2, 64 kbps   ← a real mp3, not a renamed webm
```

Checking `file` and not just the name is deliberate: a correctly-named webm is the
failure that looks like success, and it is the exact regression step 4e existed to
prevent.

**What unblocked it** was upstream, not a change here — Antiphony's transcode
service deployed for the first time on 2026-08-18 and its Worker was wired to it
(`ANTIPHONY_RENDITION_SERVICE_URL`). `GET /api/v1/audio?format=mp3` now transcodes
on demand: 2.25s cold, and **159,077 bytes out for the 318,762-byte webm source —
byte-identical to what the retired Cloud Function produced from the same input**,
which is strong evidence the service was adopted without behavioural drift.

#### ❌ The telephony half is still open

Two reasons, and the second is the real one:

1. `ANTIPHONY_RENDITIONS` is **not** set for the Worker. It is a committed var in
   `apps/telephony/wrangler.jsonc` plus a deploy — *not* a `gcloud` command; the
   Cloud Run `vox-pop-telephony` service serves no live calls.
2. **Gate 2 is unresolved.** Antiphony's audio route carries `RATE_LIMITS.read`
   (60/min, **IP-keyed**), which since its 4c miss path now governs an **ffmpeg
   run** rather than a storage read. Twilio fetches from a small IP pool, so
   concurrent calls share a handful of buckets. Antiphony's own migration spec
   records this as blocking the telephony cutover specifically.

Downloads were safe to flip ahead of that gate because one creator clicking
Download is one request from one address. Twilio is not, which is why these two
halves close separately rather than together.

**The fix is already merged and dark**, which is the unusual part: flip
`ANTIPHONY_RENDITIONS=true` on `vox-pop-api` (#898) and `vox-pop-telephony`
(#896) and both consumers stop calling this service at all. Blocked on Antiphony
supporting `format` — its Workers cutover has never deployed
(`CLOUDFLARE_API_TOKEN` empty; live `api.antiphony.dev` is `4f07b24` with
`backend: firebase`, and `?format=notareal` returns 404 rather than the 400 that
`format`-aware code emits).

So this closes by **completing 4f**, not by patching the allowlist — teaching this
service to unwrap a proxy URL is real work on a component being deleted. Gates and
ordering were in the README's § *Retirement (step 4f)* (deleted with the service
in #914).

> ✅ **4f is complete.** Both consumers were flipped to Antiphony (downloads
> 2026-08-18, telephony 2026-08-19), the Cloud Run service was deleted 2026-08-19,
> the app was deleted from this repo in #914, and the two-provider plumbing —
> `AUDIO_RENDITION_FUNCTION_URL`, `TELEPHONY_AUDIO_FUNCTION_URL`, and the
> fall-through in `buildRenditionDownloadUrl` / `buildRenditionUrl` — came out on
> 2026-08-20. The transcoder now lives in Antiphony, which adopted the same
> service. Nothing in this repo transcodes audio.
>
> One behaviour change worth knowing: a legacy record carrying a signed-GCS embed
> used to fall through to this service. There is nothing behind Antiphony now, so
> such a source degrades to `original` (downloads) or a spoken title (telephony).
> That costs nothing in practice — all 8 production replies carry proxy-shaped
> embeds, and the fallback was already returning `400` for them, which is what
> this row is about.

> ✅ **Nothing in this row is inferred any more.** The embed shape, the `400`, and
> the `format: 'original'` response were read off production on 2026-08-17, and the
> telephony half was closed by a **test call at 21:14:39** — this service logged
> `HEAD → 400` and `[audioRendition] rejected source` at 21:14:38.99, a fraction of
> a second before the call connected, so the greeting fell back to TTS.
>
> ⚠️ **The flip that fixes the telephony half is NOT a `gcloud` command.** Twilio's
> voice webhook points at the **Worker**
> (`telephony.voxpop.audio/webhooks/sip`), so the Cloud Run
> `vox-pop-telephony` service serves no live calls. `ANTIPHONY_RENDITIONS` has to
> be a committed var in `apps/telephony/wrangler.jsonc` plus a `wrangler deploy`,
> and the rollback is a second commit and deploy rather than one command.
>
> 🔄 **2026-08-19 — gate 1 cleared, gate 2 is now the only blocker.** Antiphony
> serves `?format=` in production, verified by behaviour rather than by changelog:
> `?format=notareal` answers `400` (validated and rejected) and `?format=mp3` on a
> missing blob answers `404`. So the fix for the telephony half is available — and
> deliberately NOT taken, because gate 2 is still open: Antiphony's audio route
> carries an **IP-keyed** 60/min limit, Twilio fetches from a small address pool,
> and since step 4c that limit governs an on-demand ffmpeg run. Flipping
> `ANTIPHONY_RENDITIONS` for telephony now would trade "TTS reads the title" for
> "concurrent calls rate-limit each other". Confirmed still live by a real inbound
> call on 2026-08-19: connected, greeting spoken rather than played.
>
> Note `deploy-telephony.yml` no longer exists to be wrong — the Cloud Run
> telephony service was retired the same day.
>
> This was wrong in three places until 2026-08-17 — the 4f runbook,
> `deploy-telephony.yml`'s header, and a `wrangler.jsonc` comment asserting the
> Cloud Run services were "what Twilio reaches today". All three were correct when
> written and went stale at the repoint; all three are now corrected. Worth noting
> as a pattern: **each was a claim about which deployable is live, and none of them
> failed loudly when it stopped being true.**
>
> ✅ **The class of failure is now addressed, not just the instances.**
> `deploy-telephony-worker.yml` (added 2026-08-17) deploys the live Worker on every
> push and then *asserts* `/health` reports the triggering commit. That closes the
> third of the three silent-deploy traps found in two days — alongside the pinned
> Cloud Run revision (config updates applied nothing) and the unset required env var
> (Drift #10). All three shared a shape: **the deploy reported success, the
> documentation asserted the intended state, and only behaviour disagreed.** An
> assertion in the pipeline is the only one of those three that fails loudly.
>
> Note the trap here was already *documented* — `apps/telephony/README.md` said to
> use `deploy:cf` and never a bare `wrangler deploy` — and it happened anyway. The
> Worker reported a real sha when first deployed on 2026-08-15 and `sha: "dev"` by
> 2026-08-17, so it had been re-deployed bare in between. A convention is not a
> control.

### 8. Firestore access in `apps/web` — three dev/test-only routes — ✅ closed 2026-08-15

**Closed 2026-08-15**, as Phase C prep for `specs/future/cloudflare-migration.md`
— that phase has to clear these routes regardless, since `firebase-admin` does
not run on workerd, and the spec only mentions them in passing.

`apps/web/src/lib/firebase/admin.ts` is **deleted**, and `firebase-admin` is now
unreachable from every file under `apps/web/src` — the ESLint ban that PR-F3b
added lost all four of its exemptions (the wrapper module and the three routes),
so it is a boundary now rather than a policy with holes in it. What each route
became:

| Route | Outcome |
|-------|---------|
| `app/api/auth/dev-login/route.ts` | Provisions through `POST /api/v1/system/dev/users`, then mints as before |
| `app/api/auth/e2e-login/route.ts` | Same call with no `handle`, then `completeServerLogin` — it returns a **session**, not a custom token |
| `app/api/seed/route.ts` | **Deleted** |

The new BFF endpoint (`adapters/inbound/rest/system-dev.ts` +
`adapters/outbound/firebase/dev-fixtures.ts`) is gated twice, and system-auth is
the weaker gate: `apps/web` holds the same `SYSTEM_AUTH_TOKEN` in production, so
a shared secret alone would leave "create an account under any uid I name" one
misrouted request from a real Firestore. It checks `isUsingEmulator()` before
doing any work and answers 404, not 403. Written up in `docs/system-api.md`.

**The package stays in `devDependencies`, and that is the honest end state.**
The original entry called dropping it "the actual prize" — but two standalone
Node scripts still legitimately use it: `src/scripts/seed-dev-data.mjs` (the
seeder `npm run dev:stack` runs at boot, before the BFF is up, so it cannot call
an HTTP endpoint) and `src/scripts/apply-cors.js`. Neither is `apps/web` runtime
code and neither is matched by the `src/**/*.ts(x)` rule, so the boundary is
enforced without an exemption list. The prize was reachability, not the manifest
line.

#### Two of the three were dead, which the entry below could not have told you

Worth recording, because "low priority layering cleanup" is what the registry
said and it was only half right:

- **`GET /api/seed`** had no callers anywhere in the tree. It also wrote a
  `users/{uid}/crm/` subcollection nothing reads, and put `transcription` on the
  reply **record** — where the read path, which sources it from
  `enrichments/replies/items/{id}`, silently drops it. `seed-dev-data.mjs`
  documents that exact trap in a comment. So it was a stale duplicate of a
  working seeder, producing fixtures shaped unlike anything the app reads.
  Deleted rather than ported: recreating it on the BFF would have meant
  maintaining a second seeder whose output was wrong.
- **`POST /api/auth/e2e-login`** minted a Firebase custom token for a chain that
  no longer exists. Both Playwright specs exchanged it at Identity Toolkit and
  POSTed the result to `/api/auth/session` — a path that has never existed at
  that location, and whose `/api/v1/` sibling has been DELETE-only since identity
  phase 2 made the BFF sign its own JWTs. They had been failing silently (e2e is
  not in CI). Porting `createCustomToken` to a system endpoint would have
  resurrected the credential path *and* the `iam.serviceAccounts.signBlob` grant
  that identity phase 4 deliberately retired, to serve a flow with no consumer.
  So the route keeps its name and mints a real session through
  `completeServerLogin` instead, and both specs collapse to a single request.

The generalisable part: a drift entry records where code *is*, not whether
anyone still runs it. Both discoveries needed someone to follow the callers,
and both changed the shape of the fix.

#### The original entry

**Opened 2026-08-09.** `apps/web` is specified as a pure HTTP client of the BFF
(CLAUDE.md § apps/web → BFF Bridge; `specs/architecture.md`). Three routes bypass
that and reach Firebase Admin directly through `apps/web/src/lib/firebase/admin.ts`:

| Route | Uses | Writes |
|-------|------|--------|
| `app/api/auth/dev-login/route.ts` | `getAdminAuth` + `getAdminDb` | the Auth user, `users/{uid}`, `users/{uid}/private_data/profile` |
| `app/api/seed/route.ts` | `getAdminDb` | `users/`, `prompts/`, `replies/`, `users/{uid}/crm/` |
| `app/api/auth/e2e-login/route.ts` | `getAdminAuth` only | — |

**This is a layering point, not a production risk — scope it accordingly.** All
three early-return 404 unless `NODE_ENV` is development/test *and* the emulator
flag is set; `firebase-admin` is behind a dynamic import evaluated only after that
gate; and it is already a **devDependency**, not a dependency (PR-F3b stage 5). So
the prod bundle never loads the SDK and the deployed dependency tree is clean. What
remains is that `apps/web` still *has* a Firebase Admin module and still writes app
data without going through the BFF.

> **Narrowed 2026-08-09, not resolved.** The direct `firebase-admin` imports in
> `dev-login` and `seed` are gone. Both existed solely to call
> `firestore.Timestamp.now()` / `.fromDate()`, and a plain `Date` is converted to
> a Timestamp identically by the Admin SDK on write — verified against the
> emulator: `dev-login` stores `createdAt` as a real `timestampValue`, and
> `seed` preserves its fixed dates exactly (`2026-03-20T10:00:00Z`, …). The
> `getAdminDb()` / `getAdminAuth()` coupling and the admin module itself are
> untouched.

**What it needs:** move the three routes behind BFF endpoints — the `system-*`
route family and `SYSTEM_AUTH_TOKEN` already exist for exactly this shape of
internal call — then delete `apps/web/src/lib/firebase/admin.ts` and drop
`firebase-admin` from `apps/web`'s devDependencies. That last step is the actual
prize: with no Admin SDK reachable from `apps/web` at all, the boundary becomes
ESLint-enforceable the way Drift #7's was, instead of resting on a `NODE_ENV`
check nobody re-reads.

**Priority: low**, and genuinely so — nothing is attacker-reachable and nothing is
deployed. Best done opportunistically when the seed route is next touched, or
folded into the `apps/web` → Cloudflare Workers cutover
(`docs/apps-web-cloudflare-cutover.md`), which has to account for these routes
regardless since `firebase-admin` does not run on workerd.

**Cross-ref:** the seed route is one of only two remaining writers to `prompts/`
and `replies/`. That fact killed `generateSocialVideo`, which read both — the
callable was deleted 2026-08-14 (§ Deferred Features → Social share video), so
the seed route and `functions/scripts/backfill-prompt-aggregates.ts` are now the
only code in the tree that touches either collection at all.

> **Superseded by the close.** Deleting the seed route removed one of those two
> writers, but *not* the collections' last one — `seed-dev-data.mjs` writes both
> as well, and was simply not counted here. The three writers left are that
> script, `backfill-prompt-aggregates.ts`, and nothing else. The Cloudflare
> migration's Phase C table (`specs/future/cloudflare-migration.md`) is updated
> to match.

### 7. Firestore access in the BFF's inbound REST layer — ✅ closed 2026-08-06

Found and fixed the same day; all eight files done. `adapters/inbound/rest/` now
holds no `firebase-admin` import and no `getAdminDb`/`getAdminAuth` call. Full
write-up, including the three judgment calls and the ESLint rule that would keep
it clean, in
[§ Closed 2026-08-06](archive/tech-debt-resolved-2026H1.md#architecture-drift-7--firestore-access-in-the-bffs-inbound-rest-layer--closed-2026-08-06).
One follow-up outlived it — see directly below.

### Phone-OTP user provisioning implemented twice — ✅ closed 2026-08-06

Opened and closed the same day it was created by the Drift #7 cleanup.
`ensureUserForPhoneOtp` is deleted; `auth-otp.ts` calls `ensureUserForPhone`,
so telephony and the web OTP gate now provision phone identities through one
function. Write-up in
[§ Closed 2026-08-06](archive/tech-debt-resolved-2026H1.md#phone-otp-user-provisioning-implemented-twice--closed-2026-08-06).

### Auth-SDK ownership — ✅ closed 2026-08-06

`user-auth.ts` is now the only module in `apps/vox-pop-api/src/adapters/` that
imports `getAdminAuth`, and the BFF's ESLint config enforces it. Recorded as an
optional tidy-up earlier the same day and done immediately after; write-up in
[§ Closed 2026-08-06](archive/tech-debt-resolved-2026H1.md#auth-sdk-ownership-one-module-owns-the-firebase-auth-sdk--closed-2026-08-06).

---

## Deferred Migrations

### ~~Next 15 → 16~~ — ✅ **DONE 2026-10-04**

> **Upgraded in one change.** `next`, `@next/env`, `@next/bundle-analyzer`,
> `@next/eslint-plugin-next` and `eslint-config-next` in `apps/web`, plus `next`
> in `packages/bff-client` (whose peer range is now `^15 || ^16`), all moved to
> 16.3.8, with `@opennextjs/cloudflare` 1.20.8, whose floor is 16.3.8. Nothing
> else changed on purpose. What it took:
>
> - **`--webpack` on `dev`, `build` and `build:cf`.** Next 16 builds with
>   Turbopack by default and refuses a custom `webpack()` hook, which
>   `next.config.mjs` uses to pin `jose` to its WebCrypto build. The Worker
>   bundle still carries `jose/dist/webapi`.
> - **ESLint.** `eslint-config-next` 16 is flat-config only, so
>   `apps/web/eslint.config.mjs` imports it directly instead of through
>   `FlatCompat`. It brings `eslint-plugin-react-hooks` 7, whose React Compiler
>   rules flag 14 existing patterns. Those rules are set to `warn`.
> - **`generate-sw.js`'s env** was checked: the service worker generated under
>   `@next/env` 16 is byte-identical to the one from 15.
>
> **Follow-ups, each its own change:** Turbopack builds (needs a
> `turbopack.resolveAlias` for the `jose` pin, plus a check of OpenNext's
> Turbopack output); the `middleware.ts` → `proxy.ts` rename, which `next build`
> now warns about; and fixing the 14 react-hooks findings, then raising those
> rules back to `error`. The history below is kept for the reasoning.


Opened 2026-08-08 by the dependency triage in
[`docs/security-audit-2026-08.md`](security-audit-2026-08.md). Two `npm audit`
findings against `apps/web` have **no in-range fix**, and `next@16.3.0` is the
first release that clears both:

- **`sharp` 0.34.5 (high) — was the reachable one; **no longer reachable** as of
  the Cloudflare cutover.** `GHSA-f88m-g3jw-g9cj`, four inherited libvips
  memory-safety CVEs. Next 15.5.x requires `sharp@^0.34.3`; the fix is `^0.35.3`,
  which only `next@16` asks for — so the *advisory* is unchanged.

  > **Reachability closed 2026-08-31.** The claim above was verified against
  > `.next/standalone/node_modules/sharp` — the **App Hosting** artifact. App
  > Hosting is retired; `apps/web` deploys through OpenNext to a Worker, and
  > `sharp` is a native libvips binding that cannot run on workerd. Checked
  > against the current `.open-next` build: no `sharp` anywhere, and
  > `server-functions/default/node_modules` carries 17 packages, none of them it.
  > `/_next/image` is served by OpenNext's `cloudflare/images.js`, which
  > pattern-matches `remotePatterns` and delegates to Cloudflare — **libvips is
  > not in the request path**, so no user-uploaded avatar is decoded by it.
  >
  > This row was "the only *security*-motivated row here, and the only audit
  > finding left that touches a deployed artifact through an attacker-reachable
  > path." It is now neither. Next 16 is ordinary version currency.
- **`postcss` 8.4.31 (high) — not reachable.** Next pins it exactly in every
  15.5.x. Only runs during `next build`, on CSS we author. `next@16.3.0` pins
  `8.5.23`, which is out of the affected range.

**Blast radius:** Next 15 → 16 is a framework major across the entire
dashboard — App Router behaviour, `next/image` defaults, the middleware
matcher in `apps/web/src/middleware.ts:212`, and `eslint-config-next` /
`@next/eslint-plugin-next` (both pinned to 15.x). This is a day of work minimum,
not a version bump.

> **Two items came off this list 2026-08-31, and one went on.** The
> `firebase-admin` `IgnorePlugin` is **gone** — `next.config.mjs:94` documents its
> removal, and there is no `firebase-admin` left in the tree to un-trace. "It also
> has to survive Firebase App Hosting's buildpack" is **void**: App Hosting is
> retired. What replaces both is the OpenNext adapter — `@opennextjs/cloudflare`
> must ship a build supporting the new Next major before this can move at all,
> which is a gate the old framing did not have. The surviving `webpack()` hook
> still matters for a different reason: it pins `jose` to its WebCrypto build, and
> Bluesky login on the Worker depends on it.

**Interim mitigation, now unnecessary:** an `overrides` entry forcing
`sharp@^0.35.3` would have closed the reachable half alone. It was rejected during
triage because it swaps a native binary under three consumers
(`next`, `astro`, `miniflare`) with no test that exercises image optimization —
a runtime break no green build would catch. If taken, it needs a manual check
of `/_next/image` against a real remote avatar.

> **Re-verified 2026-09-13.** Still `next@^15.5.24` with
> `@opennextjs/cloudflare@^1.20.4`, and `sharp` is still absent from the
> installed tree. One thing got *wider* since this row was written: #961 and
> #964 established that the `@next/*` siblings move with `next`, so the bump is
> now four coordinated packages — `next`, `@next/bundle-analyzer`,
> `@next/eslint-plugin-next`, `eslint-config-next` — plus `eslint-config-next`'s
> peer range. That is a reason to take it deliberately, not a new blocker.

> **The OpenNext gate cleared (checked 2026-09-23).** `@opennextjs/cloudflare@1.20.6`
> — the version already installed — declares `next: >=15.5.24 <16 || >=16.3.3`, so
> Next 16.3.3+ is supported. Dependabot's single-package #993 (`next` 16.3.5) and
> #994 (`eslint-config-next` 16.3.5) were closed rather than merged: each moved one
> member of the family alone and failed `build` on the lockstep guard. The upgrade
> is now unblocked and should land as one hand-made change.

**Trigger:** take it with the next `apps/web` framework-level change, once
`@opennextjs/cloudflare` supports the target major. The old "sooner if a libvips
CVE in this set gets a public exploit" clause is **retired** — libvips no longer
runs in the deployed artifact, so a public exploit against it would not reach us.

### ~~Astro 5 → 7 (`apps/public`)~~ — ✅ **DONE 2026-08-31**

Upgraded to `astro@7.2.9` + `@astrojs/cloudflare@14.2.5` + `@astrojs/react@6.0.4`.
`npm audit` reports **zero** astro/wrangler/miniflare advisories, against eight
before, which closes the security rationale — including the
`GHSA-2pvr-wf23-7pc7` 404-SSRF question that this row's trigger asked us to
confirm first. Confirming it became unnecessary rather than answered.

**What the estimate got right:** Tailwind was a false alarm. `@astrojs/tailwind`
peer-caps at `astro: ^5`, which looked like it forced Tailwind 4 and therefore
the shared `@vox-pop/design-tokens` preset and therefore `apps/web` + `apps/embed`
as well. It doesn't — Tailwind 3 builds and emits correctly under Astro 7, and no
`.astro` source changed.

**What the estimate missed — three runtime traps, none of which a build catches.**
All three were found by actually running the built Worker on workerd
(`astro preview`), which is the only step that would have caught any of them:

1. **`Astro.locals.runtime.env` is now a getter that throws.**
   `@astrojs/cloudflare` 14 replaced it with
   `Object.defineProperty(locals, 'runtime', { enumerable: false, ... })` whose
   `env` accessor throws *"has been removed in Astro v6"*. Because it is
   non-enumerable and absent from the exported `Runtime` type, **`locals.runtime?.env`
   typechecks clean and builds clean, then throws on the first request** —
   optional chaining does not help, since `locals.runtime` is defined and it is
   the `.env` access that throws. Both OG-image routes used it, so every social
   unfurl would have 500'd. Replaced with
   `import { env } from 'cloudflare:workers'`, which needs an ambient
   declaration (`apps/public/src/cloudflare-workers.d.ts` — read the note there
   on why that is a 6-line shim and not a 15k-line `wrangler types` artifact).

2. **The Worker would not start at all.** Astro 7 bundles SSR with Rolldown,
   which defaults `platform` to `'node'` even for a worker target
   ([vitejs/vite#21969](https://github.com/vitejs/vite/issues/21969)) and emits
   an **eager** `createRequire(import.meta.url)` at module scope. `import.meta.url`
   is undefined on workerd, so the Worker threw before serving anything. Fixed
   with `build.rolldownOptions.platform: 'neutral'` in `astro.config.mjs`.

3. **pino cannot be bundled into a workerd SSR build.** With the eager shim gone,
   pino's CJS `require("node:os")` then failed lazily on the first SSR request
   instead. `packages/bff-client/logger.ts` imports pino and apps/public pulls it
   in three ways. pino ships `browser.js` for exactly this — wrangler/esbuild
   finds it via the legacy `browser` field, which is why *the BFF* runs pino on
   workerd without help, but Vite's SSR resolver does not. Aliased explicitly.

**Two config changes worth knowing about beyond the upgrade itself:**

- `wrangler.jsonc`'s `main` is now `@astrojs/cloudflare/entrypoints/server` — a
  package entrypoint, not `./dist/_worker.js/index.js`. Adapter 14 builds through
  `@cloudflare/vite-plugin`, which resolves `main` during Vite's *config* phase,
  before any output exists, so a build-output path fails the build outright. The
  build then emits `dist/server/wrangler.json` plus a `.wrangler/deploy/config.json`
  redirect, and `wrangler deploy` follows it — assets resolve to `dist/client`
  automatically and `html_handling: "drop-trailing-slash"` is carried through.
  **Deploy still requires build-then-deploy in that order**, which is what
  `deploy-workers.yml` already does.
- **`session: false` is now set.** Adapter 13+ configures Astro sessions on
  Cloudflare KV by default and writes `kv_namespaces: [{ binding: "SESSION" }]`
  into the generated config, which Cloudflare **auto-provisions on deploy**.
  apps/public has no session state, so that would have silently created a KV
  namespace nothing reads.

**Verified on workerd, not just built:** all 16 prerendered routes 200 with no
trailing-slash redirect (the `html_handling` guarantee this app's config exists
to protect), both OG routes return a valid 1200×630 PNG, and `/api/csp-report`
returns 204 with structured output — which is the pino path, so fix 3 is
confirmed rather than assumed.

> **The lesson for the next adapter major.** Every one of the three traps passed
> `astro build` *and* `astro check` *and* `tsc --noEmit`. The registry's own
> warning applies with force here — apps/public auto-deploys from `master` with
> no test gate, so all three would have shipped green and broken SSR in
> production. **Run the built Worker before merging an adapter major.**

### Astro 7 — what the estimate said, and where it was wrong — `[historical]`

> **✅ Superseded — the upgrade shipped the same day.** The row above is what
> actually landed. This section is kept because of where it was **wrong**: it
> called the deploy contract "the only real blocker," on the strength of a
> passing build. Three further problems existed, and none was visible until the
> built Worker was run on workerd. **A green build was treated as the finish
> line — exactly the mistake that would have shipped the breakage.** The
> half-day estimate held only because they were caught before merge, not after.

**Someone reading this row would budget for the wrong thing.** The upgrade was
first attempted end-to-end on a scratch branch — `astro@7.2.9`,
`@astrojs/cloudflare@14.2.5`, `@astrojs/react@6.0.4` installed, `astro build`
run, then reverted. What follows is what that pass observed.

> **First, the thing that makes people think this is done:** commit `8f072f8b`
> is titled *"migrate apps/public to Astro 7"* (2026-08-01, #791). **It installed
> Astro 5.** That PR created `apps/public` with `"astro": "^5.4.0"`, and its body
> is entirely about the `@vox-pop/shared` rename — the Astro version in the title
> is simply wrong. Nothing has ever been on Astro 6 or 7 here.

**What does *not* break — the expensive-sounding half:**

- **Tailwind 3 keeps working, and `@astrojs/tailwind@6.0.2` keeps working with
  it.** Its peer range caps at `astro: ^3 || ^4 || ^5`, so this *looks* like it
  forces Tailwind 4 — which would drag in `@vox-pop/design-tokens`' JS preset and
  therefore `apps/web` and `apps/embed` too, turning a one-app upgrade into a
  design-system migration. **It does not.** The build completed and emitted a
  59 KB stylesheet containing `md:pt-20`, `divide-border` and `group-open` — the
  exact utilities `tailwind.config.ts` documents as previously purged. The
  integration is configured `applyBaseStyles: false` and `postcss.config.mjs`
  already runs `tailwindcss` + `autoprefixer` directly, so it is close to a no-op
  and Astro picks the PostCSS config up on its own. Dropping the integration
  entirely is a plausible one-line cleanup, **not a prerequisite.**
- **No `.astro` source changes surfaced.** All 16 routes prerendered. This is
  what the feature-by-feature audit above predicted (no `define:vars`, no spread
  props, no `transition:*`/`ClientRouter`, one static named slot) and it held.

**What does break — one thing, and it is structural:**

**`@astrojs/cloudflare` 12 → 14 changes the build and output contract.** Adapter
14 builds through `@cloudflare/vite-plugin`, which resolves `wrangler.jsonc`
*during* config resolution. Ours sets `"main": "./dist/_worker.js/index.js"` — a
build **output** — so the build fails before it starts:

```
The provided Wrangler config main field (…/dist/_worker.js/index.js)
doesn't point to an existing file
    at maybeResolveMain (@cloudflare/vite-plugin/dist/index.mjs)
```

With the config moved aside the build succeeds, which is how the Tailwind result
above was obtained — and it emits **`dist/client` + `dist/server`**, not adapter
12's `dist/_worker.js/` + assets layout. So this is not a `main` typo: the deploy
model inverts. Today `astro build` produces a Worker and `wrangler deploy` ships
it; under adapter 14 the Vite plugin owns both. `wrangler.jsonc` needs `main` and
`assets.directory` rewritten against the new layout, and the Workers Builds
project settings for `vox-pop-public` have to match.

Two smaller items in the same pass:

- Adapter 14 **auto-enables Sessions on a `SESSION` KV binding**
  (`[@astrojs/cloudflare] Enabling sessions with Cloudflare KV`). Either create
  the namespace or disable it explicitly. We use no sessions in `apps/public`.
- Astro 7's Vite is **Rolldown**-based and warns that
  `optimizeDeps.esbuildOptions` is deprecated in favour of
  `optimizeDeps.rolldownOptions`. The warning comes from a dependency, not from
  our `astro.config.mjs`, so it is a watch item rather than an edit — but it is
  the signal that the bundler underneath changed.

**Payoff, measured:** `npm audit` reports **zero** astro/wrangler/miniflare
advisories afterward, against eight before. That closes this row's entire
security rationale, including the `GHSA-2pvr-wf23-7pc7` 404-SSRF question — which
means the upgrade **is the cheaper path than confirming the SSRF**, inverting the
trigger written above it.

**Honest estimate: half a day**, nearly all of it on the wrangler/deploy
restructure and verifying a preview deploy — not on Astro itself, and not on
Tailwind. The risk is concentrated in exactly one place: `apps/public` is the
marketing site, deployed by Workers Builds from `master` with no test gate, so a
broken output contract ships silently. Do it behind a preview deploy, and watch
that dashboard setting.

### Gemini → Cloudflare's model selector — `[doc-only]`

**DECIDED 2026-09-13 (Brad): Workers AI, for now.** *"I think we want to use
workers AI for these features for now. I don't know how well ai gateway and
workers ai work together."*

**Take the "for now" and the uncertainty literally — both are part of the
decision.** The fork below is resolved in favour of the left column; the right
column is not rejected on the merits, it is deferred because **whether the two
compose is an open question nobody has checked.** Do not design as though
stacking a gateway in front of Workers AI later is free, and do not assume it is
impossible either. **Verify it before either relying on it or ruling it out** —
and note that whichever way that lands, the caching argument below moves with
it, because it was the main thing the gateway branch was buying us.

**Second requirement, same conversation:** *"when we implement these, we should
add some sort of tracking to our admin panel."* Sized below — it is much
cheaper than it sounds.

**What exists today.** One provider call, behind one port, which is the reason
this is cheap: `reply-scorer.ts` exports `geminiReplyScorer` implementing the
`ReplyScorer` interface, and `reply-enrichment.ts:151` takes it as
`opts.scorer ?? geminiReplyScorer`. It lazily imports `@google/genai`, calls
`ai.models.generateContent` with `responseMimeType: 'application/json'`, and
hands the result to `GeminiScoreSchema` — a sanitizing schema that **never
throws**, degrading each field independently because the transcript is a
stranger's speech. The model is `gemini-3.1-flash-lite`, overridable via
`GEMINI_MODEL`; the key is the `GEMINI_API_KEY` secret.

**So the migration is "write a second `ReplyScorer`", not "rewrite enrichment."**
The port, the prompt, the JSON contract and the sanitizer are all provider-
agnostic already. That is the good news and it is worth saying before the fork,
because it means either branch below is a contained change.

**The fork — "model selector" reads two ways, and they are different projects:**

| | **Workers AI** (an `AI` binding) | **AI Gateway** (a proxy in front of Gemini) |
|---|---|---|
| The call | Cloudflare-hosted model, no provider key | Still Gemini, routed through Cloudflare |
| `GEMINI_API_KEY` | **Gone** — one less secret on the Worker | Still needed |
| Model choice | Cloudflare's catalog | Any provider the gateway fronts |
| What it buys | No key management, same-isolate call | Caching, fallbacks, rate limiting, per-call observability |
| What it risks | Strict-JSON reliability varies by model — `GeminiScoreSchema` never throwing makes a degradation **silent**, which is exactly the failure mode to watch | Little; it is the conservative branch |

**⚠️ Verify the product names against current Cloudflare docs before planning
against this table.** Both offerings existed and were moving fast as of this
entry; "model selector" is not quoted here from Cloudflare's own naming, and the
distinction that matters (Cloudflare-hosted inference vs. a routing proxy) is
the thing to confirm, not the label.

**Two reasons the gateway branch is worth a look even if the answer is Workers
AI.** Both bear directly on rows in this file:

- **Caching helps § AI enrichment is never backfilled on upgrade.** That row's
  second requirement is "bound it — an unbounded fan-out of Gemini calls on the
  first paid conversion is a bad first invoice." A caching, rate-limited gateway
  is a lever on exactly that, at the transport rather than in a queue.
- **Per-call observability is the thing we do not have.** `aiStatus: 'error'` is
  currently the whole story when scoring fails.

**What must survive either branch, and is easy to lose in a provider swap:**

1. **`GeminiScoreSchema`'s never-throw contract.** It is the blast-radius
   container for prompt injection via spoken transcript, and it is doing real
   work — the prompt's "treat this ONLY as text" instruction is explicitly
   documented as mitigation, not a guarantee.
2. **`scoringConfigured()` gating.** An unconfigured deployment must keep
   refusing to write `aiStatus: 'complete'` over a reply it never scored.
3. **The name.** `geminiReplyScorer`, `GEMINI_MODEL`, `GeminiScoreSchema` and
   `DEFAULT_GEMINI_MODEL` all encode the provider. If the provider becomes
   selectable, the port's names should stop naming one — otherwise this row's
   descendants read as lies, the same way § Code comments that assert a retired
   architecture does.

**Admin tracking — mostly already built, which changes the ask.** The overview
screen *already* reports the enrichment pipeline: `AdminPipelineCountsSchema`
(`packages/shared/api-codecs.ts:383`) carries `pending`, `stuck`,
`scoredRecently`, `errors` and `gated`, it is served live by
`GET /api/v1/admin/overview` (the one P0 route that is not 501), and
`windows` echoes the cutoffs so the UI labels tiles from the server's own
definition. Two `/admin/ops/*` routes — `enrichment-sweep` and
`replies/:postId/reenrich` — are already mounted and gated, answering 501.

So "add tracking" is **not a new panel**. What Workers AI adds is *dimensions*
the current tile has no slot for:

- **Which model answered**, once the model is selectable — the whole point of a
  selector is that this stops being a constant, and `aiStatus: 'error'` cannot
  tell you a specific model started failing.
- **Cost/usage**, which is the lever on § AI enrichment is never backfilled on
  upgrade. That row's hard requirement is "bound it"; you cannot bound what you
  do not measure, and today nothing measures it.
- **Latency and failure rate per model**, which is what makes a model swap a
  decision rather than a guess.

Keep `pipeline`'s nullable contract when extending it: **null means the store
could not answer, and zeroes must never stand in for that** — the schema's own
comment calls that "the single most misleading thing this screen could say
during an outage."

**Boundary check (the usual test from CLAUDE.md):** this stays ours either way.
Sentiment, energy and engagement are judgements about how an audience behaved,
not facts about the bytes — so moving *where* inference runs does not move the
feature to Antiphony. Transcription is the one that is already upstream's, and
nothing here changes that.

### People enrichment split — `[doc-only]`

**Spec:** `specs/archive/people-enrichment-split.md`. Design complete; the
storage + per-target notes/merge routes shipped on the BFF at
`/api/v1/people/*` (2026-07-25). What is still deferred is the *cross-device*
half: bulk list/delta pull and the hashed discovery directory.

**Trigger:** ~~first request for cross-device person-identity merging~~ — **the
bulk-pull half of this fired 2026-08-09**, when `apps/mobile`'s sync engine was
wired up. The flush works (`POST /people/{targetUid}/notes` is a merge-write, so
a field delta flushes cleanly), but there is **no CRM pull**: reconciling
`crm_enrichment_mirror` through the per-target GET would be one request per
mirrored contact on every foreground, which is the N+1 the bulk endpoint exists
to prevent. So the mirror is write-through only — a notes/tags edit made on the
web dashboard does not reach the handset. See `apps/mobile/src/sync/crm-wire.ts`
and the `pullDeltas` header for where the pull would attach.

The identity-merge half is still on its original trigger ("mark @bob and +1234 as
the same person"), as is the hashed discovery directory.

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

### Social share video — silently dead since the Antiphony migration — `[issue]`

Found 2026-08-08 while removing the browser's Firebase SDK (identity phase 1).
`functions/src/callable/generateVideo.ts` reads `prompts/{entityId}` and
`replies/{entityId}` from Vox Pop Firestore and 404s when the doc is missing.
**Nothing has written those collections since prompts and replies became
Antiphony posts** — the only remaining writers in the tree are
`apps/web/src/app/api/seed/route.ts` (dev seed) and
`functions/scripts/backfill-prompt-aggregates.ts`. So every real prompt created
post-migration throws `not-found`, and the failure was invisible because the
entry point sat behind a dialog that reported it as a generic generation error.

The browser half is **gone** as of the same change: `ShareVideoDialog`,
`use-video-generation.ts`, and `lib/video/generate-video.ts` were deleted and
the "Generate share video" button removed from `SharePromptDialog`, which is
what took `firebase/functions` out of apps/web.

**The server half is now gone too — deleted 2026-08-14.** `callable/generateVideo.ts`,
`services/videoService.ts`, and the two helpers only they used
(`services/enrichmentStorage.ts`, `utils/storage.ts`) are out of the tree, along
with the `/callable` directory. The original entry left the callable in place as
"harmless, and the only working `generateWaveformVideo` implementation"; that
reasoning expired once the Cloudflare migration scoping made keeping a dead 2GiB
ffmpeg service a live cost rather than an inert one. Git history holds the
implementation if it is ever wanted back.

Two loose ends this left — **both closed as of 2026-08-31:**

- ~~**The pricing page still sells it.**~~ **Closed by the marketing copy pass**
  (#919/#920). `apps/public/src/copy/plans.ts` no longer mentions
  `socialVideoShare` on any plan. The product call this row asked for was made by
  dropping the claim.
- ~~**`ReplyView` still carries the `socialVideo*` field cluster.**~~ **Removed
  2026-08-31**, and more of it than this row knew about: the cluster appeared in
  **three** schemas, not one — `ReplyView` (plus its `ReplyViewPublicSchema` strip
  list and `toReplyViewPublic`'s destructure), `PromptRecordSchema`, and the
  legacy `ReplyEnrichmentRecordSchema`. All gone, along with the fixture and the
  "strips the entire social-video cluster" test that guarded a field nothing
  wrote. Nothing referenced the cluster outside `packages/shared` and one comment
  in `antiphony-view-adapter.ts`.

  > The successor `ReplyAppEnrichmentRecord` schema *documented* social video as
  > one of two clusters it "deliberately dropped, not deferred-as-optional,"
  > pending the open audio-storage-and-signing decision. That is now overstated —
  > there is no feature to defer. Its comment names voice isolation only, which
  > is the cluster that genuinely is still waiting on that decision.

**Rebuilt client-side, 2026-09-24.** The rebuild did not follow the old plan
(a BFF route in front of a container running ffmpeg). Per
`specs/future/social-video-revival.md` it renders prompts only, in the
creator's browser: canvas + WebCodecs + an mp4 muxer, from Antiphony's
`embed.waveform` and `embed.transcript.segments`, behind "Download share
video" in `SharePromptDialog`. The browser cannot read Antiphony's audio proxy
cross-origin (it sends no CORS headers, by design), so the bytes come through
the BFF's author-only `GET /api/v1/prompts/{postId}/audio`, which takes only a
prompt id and fetches that prompt's blob with the app's own credentials —
spec § 8.
Catalog row: `enrichment.social-video` (`status: shipped`) in
[`docs/features.yaml`](features.yaml).

### The `analytics` rollup is declared on every prompt and written by nothing — ✅ closed 2026-10-04

**Closed 2026-10-04 by building it.** `reply_enrichments` gained `root_post_id`
(`apps/vox-pop-api/migrations/0011_reply_root_post_id.sql`), written by
`reply-creation.ts` beside the `reply_count` bump, and the BFF's prompt reads
aggregate it with one grouped query per page
(`getPromptEnrichmentRollups` in
`apps/vox-pop-api/src/adapters/outbound/postgres/reply-app-enrichment.ts`).
Aggregated on read rather than counted on write, because a reply can be
re-scored and a counter would double-count it; the migration argues it in full.
Author reads only (`GET /prompts`, and `GET /prompts/{postId}` for the author).
Replies archived in the inbox still count. The wire also carries
`{ scored, pending, gated }`, so the panel shows the upsell to a gated account
and the pending copy only when something is pending. "Highest engagement" is
back as a sort.

**Still to do by hand:** rows written before 0011 have no root and stay out of
every rollup until `apps/vox-pop-api/scripts/backfill-reply-roots.ts` runs
against production (dry run by default; `APPLY=1` writes). Org prompt lists
don't compose the rollup yet; that waits on § Org-scoped prompts.

The original write-up follows.


Opened 2026-09-13 by the registry audit. Found by reading
`specs/prompt-reach-analytics.md` § 1.2, which states the problem plainly and
which **no row in this file pointed at** — the spec was tracking its own
leftovers, so the debt existed only inside a document that gets archived when
its phase lands.

`PromptViewSchema.analytics` (`packages/shared/types/views.ts:203`) declares
`avgEngagementScore` and `sentimentBreakdown`. **Nothing populates either, on
any read path.** `antiphony-view-adapter.ts:170` says so in a comment — they are
the F4 enrichment cluster, left `undefined` rather than faked — and prompt-reach
phase 1 deliberately did not change it: the beacon fills `{ views, listens }`
and leaves the rest alone.

**Why this is a row and not a footnote.** The per-reply scores are real
(`composed-reply-view.ts:115-118` lifts `sentiment`, `energyLevel` and
`engagementScore` straight off the enrichment row); only the per-prompt rollup
is missing. So the
dashboard's prompt performance panel renders its aggregate section's empty state
for **every account, paid or free**, and two things follow:

1. `docs/features/dashboard-prompt-analytics.md` documents a free/paid split
   **no user has ever experienced**, because neither half renders. A feature doc
   describing behaviour that does not occur is the same class of problem as
   § The upsell links to a plan nobody can buy — the product claims a capability
   at the exact moment the user goes looking for it.
2. That doc is careful that *"No sentiment data yet"* is **"a lie to a free
   account"**. Right now it is shown to everyone, so the distinction it was
   careful about is inverted: the paid account gets the free account's message.

**Two honest ways out, and they are not equivalent:**

- **Build the rollup.** Aggregate the per-reply scores that already exist onto
  `prompt_app_state` the way `replyCount` is, and compose it. This is the
  intended F4 work and the only one that makes the feature doc true.
- **Stop declaring it.** Drop the two fields from the schema until something
  writes them, and let the panel not have the section. Cheap, and it removes a
  schema promise the code does not keep — but it is a product retreat, so it is
  Brad's call, not an engineering one.

**Do not close this by changing the copy alone.** The empty state is honest
about being empty; the problem is that it is permanent and that a paid gate sits
in front of it.

### Prompt reach phases 2–4 — `[doc-only]`

**Spec:** `specs/prompt-reach-analytics.md`. **Phase 1 shipped 2026-09-06** —
views counted by a public client beacon (`POST /api/v1/reach`) into nullable
`prompt_app_state.view_count`, composed onto `PromptView.analytics`, rendered
with a small-n floor on the reply rate.

Deferred, in the spec's own order: **listens** (phase 2, client-only work), the
**Analytics Engine trend** (phase 3), and **unfurls** (phase 4). Nothing blocks
them; they were scoped out to ship the headline number first.

**One constraint that travels with all three, and is easy to lose:** the beacon
is public and therefore advisory. **Nothing that spends, gates, bills or ranks
may read these numbers.** If a later feature wants reach as an input to any of
those, it needs a different, authenticated counter — not a re-reading of this
one.

### Data export — promised in the privacy policy, doesn't exist — `[issue]`

Raised 2026-07-28 during the `apps/marketing` copy audit. It had **three**
strands, and as of 2026-08-06 two are done:

| Strand | State |
|--------|-------|
| The per-reply download was raw browser output | **Fixed 2026-08-06** (see below) |
| The copy promised data access the product couldn't honor | **Fixed by the copy pass** — no live false claim remains |
| No bulk export exists | **Open.** The only remaining work |

The title above is now half-wrong and kept only because the archive links to its
anchor: *export* does not exist, but *download* does, and the privacy policy no
longer claims otherwise.

> **The per-reply download is FIXED — and as of 2026-08-31 it is fully done.**
> It used to be a plain `<a download>` in `ReplyDetailPanel.tsx` pointed at the
> stored object under a filename that resolved to a raw content address. It now
> goes through `GET /api/v1/replies/{postId}/download`, which authorizes the
> prompt owner, resolves an mp3 rendition, and returns `{ url, filename, format }`.
>
> Three decisions inside it worth keeping:
>
> - **`Content-Disposition` is a trust boundary, treated as one.** The name
>   carries user-authored title/handle text and arrives as a query param on a
>   *public* endpoint. `buildContentDisposition` allowlists the quoted token to
>   `[A-Za-z0-9._-]` (so CRLF/quote injection is impossible by construction, not
>   by escaping) and RFC 5987-encodes the `filename*` token, including the `'()*`
>   that `encodeURIComponent` leaves behind. Tested against injection directly.
> - **It degrades instead of breaking.** The BFF `HEAD`-probes the rendition
>   before handing over the URL — which doubles as a cache warm. Probe fails, or
>   no rendition available? The response carries the raw blob URL with
>   `format: 'original'` — never a link that 400s after the click.
> - **The `original` fallback cannot apply a filename at all.** `download` is
>   ignored cross-origin and a pre-signed URL cannot have
>   `response-content-disposition` added after the fact. Unchanged, by necessity.
>
> > **What closed the last gap (2026-08-31).** This entry carried ~40 lines
> > tracking a split state: the deployed function was the `telephonyAudio` alias
> > from #776, which **ignored `filename`**, so downloads arrived as mp3 named by
> > content address, and the entry said "deploying `functions/` completes the
> > feature." That never happened and no longer can — `functions/` was retired
> > 2026-08-16. Instead **#898 moved `Content-Disposition` ownership onto the BFF**,
> > and #914 moved transcoding to Antiphony. The filename comes from the tier that
> > authorizes the download, which is where it belonged; the deploy step, the
> > `AUDIO_RENDITION_FUNCTION_URL` var, the alias, and the deploy-manifest
> > archaeology are all void. *(The removed text is in git if the `gcloud
> > functions list` vs. `gcloud run services list` lesson is ever wanted; the short
> > version is that gen2 functions **are** Cloud Run services, so the latter is
> > ground truth.)*

Why that was load-bearing rather than cosmetic, and why it still governs the
bulk-export design: WebM/Opus does not import natively into Premiere, Pro Tools,
or Logic. It's fine in Descript, Audacity, and Reaper. So "download the reply and
drop it into your edit" — which is the *primary* portability story now that the
open-source framing is dropped (Vox Pop is not open source; see § Positioning
below) — was true for roughly half the market and a conversion chore for the half
with pro-podcast budgets. **A bulk export that ships webm would reintroduce
exactly this problem at scale**, so it should reuse the same rendition service
rather than zipping stored blobs. The live help copy still tells creators to
"convert it if your editor needs something else" — that sentence is the friction,
and it comes out once the deploy step lands.

> **Re-checked 2026-08-06: the copy half of this entry was stale and is
> corrected below.** It listed four surfaces making promises the product could
> not honor, headed by a privacy-policy claim called "the one that matters".
> **All four were already rewritten** in the copy pass this entry anticipated,
> and the files moved in the Astro migration (`apps/marketing/src/app/privacy/page.tsx`
> → `apps/public/src/pages/privacy.astro`; the copy modules → `apps/public/src/copy/`).
> **There is no live false claim about data access.** Do not go looking for the
> old strings — they are gone.

**Where the copy actually stands.** Two different jobs, only one of which is
gated on bulk export:

- **Honest today, restorable after step 2** — both describe bulk export as
  unshipped, which is true:
  - ~~`apps/public/src/copy/landingCopy.ts:107`~~ — **gone, verified
    2026-09-13.** There is no "in the works" claim left in `landingCopy.ts` at
    all. This bullet contradicted the parenthetical three paragraphs down, which
    said the same thing; the parenthetical was right.
  - `apps/public/src/copy/helpCopy.ts:181` (was `:156`) — *"… Bulk export of
    your whole contact list is in the works."* **The only surviving one.**
  - `apps/public/src/pages/privacy.astro:46` — *"Creators can download the audio
    for any individual reply from their dashboard, and you can request a copy of
    the data we hold about you by contacting us."* Scoped-down and accurate; step
    1 makes it *more* true, not less. The compliance-shaped risk this entry was
    opened for is **already closed by the copy**, independent of bulk export.
- **Format claims — resolved, nothing to do.** Two surfaces used to describe the
  *capture* format (WebM/MP4) as the *download* format, which stopped being true
  when step 1 shipped. `landingCopy.ts:95`'s sentence is gone, and
  `helpCopy.ts:122` now reads *"Download the audio as MP3 and drag it straight
  into your edit."*

  That wording deliberately **claims the format and not the filename**, which was
  the right call under the split state described above — but the caveat is now
  moot: since #898 the BFF owns `Content-Disposition`, so downloads are mp3 *and*
  properly named. The copy is true and would stay true if strengthened; no edit
  is required either way.

**Nothing exports in bulk** — re-verified 2026-08-31. No bulk-export route on
the BFF, and no export UI in settings. *(`SettingsForm.tsx` no longer exists; the
settings page was split into `components/features/user/settings/` —
`SettingsHub`, `AccountSettings`, `ProfileSettings`, `CallRoutingSettings` — and
none of them carry one.)* Bulk export was reported in progress (Brad,
2026-07-28), and re-checks on 2026-08-06 and 2026-08-31 both found **no code for
it anywhere in this repo** — so it is either being done outside this workspace or
the note is stale. Confirm before starting; this entry is here so the
promise/implementation gap is recorded rather than rediscovered.

**What it needs, in dependency order:**

1. ~~**Transcode + name on download**~~ — **DONE**, and fully landed as of #898.
   Serves mp3 as `show-prompt-replier.mp3`, named by the BFF. No deploy step
   outstanding; see the block above.
2. **Bulk export — DECIDED 2026-07-28 (product owner): audio only.** *(This
   entry read "2026-08-05" until 2026-08-06; corrected to match § Where to start
   and the archive's "one new decision landed 2026-07-28 — bulk-export scope",
   which agree against it. Both spellings entered the doc in the same commit,
   #805, so one was always a typo.)*

   > **Route landed 2026-10-04: `GET /api/v1/exports/replies`**
   > (`apps/vox-pop-api/src/adapters/inbound/rest/exports.ts`), built to the plan
   > Brad approved the same day: a paginated manifest (25 per page, max 50) of
   > per-reply download links over the same set as `/replies/feed`, status
   > defaulting to `all`, filenames made unique with a short id, free on every
   > plan, its own `export` rate-limit preset (10/min).
   >
   > **Personal API keys landed the same day**, which answers Open Design
   > Question #4 as *direct on the BFF*: a `vpk_` key (Settings → Account &
   > security, stored as a sha256 in `api_keys`) is exchanged at
   > `POST /api/v1/auth/token` for a 15-minute session JWT with a third
   > audience, `api`. `requireAuth()` stays creator-only by default, so that
   > token reaches the export route and nothing else. **Still open:** the docs
   > page and the step 3 copy change.

   **Delivery shape, 2026-09-13 (Brad): *"can potentially be an API only
   experience."*** Recorded as a leaning; it narrows this step usefully and
   changes step 3.

   > **What API-only buys, and it is more than it sounds.** This row's hardest
   > open question is *where the work runs* — "N transcodes and a zip do not
   > belong in a request handler." API-only can **dissolve** that rather than
   > solve it: hand back a paginated manifest of per-reply download URLs (the
   > `GET /replies/{postId}/download` route already resolves, names and warms
   > each one) and let the client do the fetching. No zip, no fan-out, no job
   > runner, no new place for the work to live. That is a genuinely smaller
   > feature than the one this row has been sizing.
   >
   > **What it does not discharge.** `helpCopy.ts:181` promises bulk export to
   > **creators**, not to developers — and most of them cannot call an API. So
   > API-only ships the *portability* story (which is the load-bearing
   > no-lock-in claim, per the positioning note below) while leaving the
   > *promise in the copy* unkept. That is not a compliance problem — the
   > privacy-policy risk closed with the copy pass, and the per-reply download
   > is the honest answer for an individual — but step 3 then has to say
   > "available via the API" rather than being strengthened, or the sentence has
   > to go. **Decide which when the route lands.**
   >
   > **It also promotes Open Design Question #4 from abstract to blocking.**
   > "Programmatic POST access: direct on the BFF or build `apps/api-gateway/`?"
   > is currently parked. An API-only export *is* programmatic access, so it
   > needs an answer on auth for non-browser callers (the session JWT is a
   > browser credential) before it can ship. Note the positioning below: the
   > public API is coming but the internal API was reworked and its docs need a
   > rewrite — so this may land against an API that is not yet public, which is
   > fine for an export but means the copy cannot point anywhere yet.

   The scope question ("audio only, or audio + the listener CRM — contacts, notes, tags,
   reply history?") is settled in favor of the workflow story: ship the
   recordings, properly named and transcoded. **Listener-CRM export is a
   deliberate later addition, not a drop** — record it here when it's picked up.
   Consequence for (3): the privacy policy can only be restored to a claim about
   *audio* download; the CRM half of "download your data" stays out of the copy
   until the CRM export lands.
   *Two pieces of (1) are directly reusable:* `buildAudioDownloadFilename`
   (`packages/shared/utils/audio-filename.ts`) already produces per-reply names —
   note that it deliberately does **not** disambiguate collisions, which a zip
   must — and `lib/audio-rendition.ts` already resolves and warms renditions from
   the BFF. The open question a bulk export adds is *where the work runs*: N
   transcodes and a zip do not belong in a request handler.
3. **Update the copy** — down to **one** move, after (2) ships: strengthen the
   surviving *"Bulk export of your whole contact list is in the works"* claim at
   `helpCopy.ts:181`, scoped to **audio** per the decision in (2). The
   listener-CRM half stays out of the copy until a CRM export exists — note the
   current sentence promises exactly the CRM half that (2) does *not* cover, so
   this is a correction, not just a strengthening.

   *(The other move this step used to list — correcting the WebM/MP4 format
   claims — is **done**; the marketing pass and #898 between them settled it. And
   the second "in the works" claim in `landingCopy.ts` is gone. The privacy policy
   needs nothing: it was already scoped down to what's true.)*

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

> ✅ **RESOLVED 2026-09-13 (Brad), same day it was raised — the row is NOT
> blocked.** *"we probably don't need to adopt spaces right now, but we can
> definitively say that the prompt should stay public."*
>
> **Two things settled, and the second is the more useful one.** Spaces are not
> adopted now — so the 2026-08-06 decision below **stands unchanged** and phases
> 1–2 are unblocked. And *"the prompt should stay public"* is now a stated
> product invariant rather than an assumption inherited from how the feature
> happens to work: **a prompt is a public link, always.** That closes the
> contradiction the reopening was about, and it settles the design at the first
> of the two readings considered — **orgs scope the relationship data, not the
> posts.** The org aggregates who replied, the CRM notes, the screening state;
> the prompt itself stays a public URL. That needs no protocol change, no
> upstream primitive, and no visibility model.
>
> **Write the invariant down where it binds, not just here.** It rules out a
> whole family of future designs (org-private prompts, team-internal prompts,
> unlisted-by-default), and this file is not where someone building one of those
> would look. `specs/organizations.md` is.
>
> *(The reopening below is kept because the reasoning is what makes the
> resolution legible — and because "orgs as spaces" will be proposed again, and
> the reason it was set aside is worth having on hand.)*

> ⚠️ **Raised and set aside 2026-09-13 (Brad).** *"I was thinking about Orgs
> being at protocol 'spaces', though that may not work if we want the prompts to
> be public."*
>
> **Read the two together, because they are in direct opposition.** The
> 2026-08-06 call is that an org is an app-layer access construct and the
> platform should have **no** organizations surface. "Orgs are protocol spaces"
> says the opposite: that an org is a *protocol* concept with a home upstream.
> Everything in this row below is written under the first assumption. Do not
> start phases 1–2 until this is settled — the whole point of the phases is
> *where the index lives*, which is the exact thing back in question.
>
> **Brad's own caveat was the crux, and it is what decided it.** A "space" that
> scopes visibility only makes sense if the things inside it are scoped. A Vox
> Pop prompt is public — it is a link you hand your audience, rendered by
> `apps/public`, unfurled on social, embedded. **A public post inside a private
> space is a contradiction**, so one of the two has to give:
>
> - **Orgs scope the *relationship data*, not the posts.** The prompt stays
>   public; what the org aggregates is who replied, the CRM notes, the
>   screening state. This is consistent with 2026-08-06 ("particularly for
>   aggregating relationship info") and needs no protocol change at all.
> - **Orgs scope the posts, and some prompts stop being public.** A real
>   product change — internal/team prompts as a distinct kind — not a
>   re-homing of the same feature.
>
> **The first reading costs nothing** and is the one that was taken; the second
> is a new feature wearing an infrastructure question's clothes.
>
> **One fact that flips with this decision, noted so it is not rediscovered:**
> the `orgId` facet on the upstream record (see below) is *wrong* under
> 2026-08-06 and *right* under "orgs are spaces." The field Brad is circling has
> been sitting on the platform record the whole time; it was the app-layer
> decision, not the schema, that made reaching for it a tier violation. If the
> decision reverses, so does that correction.
>
> ⚠️ **Before pricing any of this: "space" is used loosely here.** Confirm what
> the AT Protocol actually offers today — a shipped primitive, a proposal, or a
> community convention — because this row's cost is dominated by that answer,
> and an upstream primitive that does not exist yet is a blocker outside this
> repo, which is the category 2026-08-06 was trying to get *out* of.

> **UNBLOCKED 2026-08-06 (product owner) — the upstream dependency was the wrong
> design.** "Orgs are strictly Vox Pop, not Antiphony, and they're an **access
> function**, particularly for aggregating relationship info." That settles the
> question this entry had been waiting on: an org is an app-layer permission and
> aggregation construct, so the platform should have **no** organizations
> surface — including no `?orgId=` filter on `GET /posts`. Asking Antiphony to
> index a Vox Pop access concept was pushing an app concern down a tier. Read the
> analysis below with that correction in mind: the *facts* about what each tier
> supports still hold; the conclusion about who has to change does not.

> **Re-checked 2026-08-05, and again 2026-09-13: it has not been done, and
> both blockers stand, unchanged.** `CreateAudioPostRequestSchema`
> (`packages/shared/api-codecs.ts:13`) still has exactly six fields — `text`,
> `title`, `embed`, `reply`, `langs`, `selfLabels` — and no `orgId`; the BFF's
> create-prompt route still documents org attribution as out of scope
> (`prompts.ts:53`); and both org routes still carry their "pending the `orgId`
> post facet" notes (`organizations.ts:92` and `:226`, with the response
> description at `:110` still reading "always empty pending the `orgId` post
> facet"). **One thing that looks like
> progress and isn't:** `CreatePromptRequestSchema` *does* carry
> `orgId: z.string().nullable().optional()` (`api-codecs.ts:107`, "explicit org
> context override"). That's the **app-layer** prompt-create codec — the field is
> accepted at the BFF edge and then goes nowhere, because the platform request it
> is translated into has no slot for it. Don't read it as the facet being wired.

**The intended model** (confirmed with Brad, 2026-07-26): a post is always
authored **by** the individual who recorded it, but may be created **under** an
org the author belongs to, and is then visible to that org's other members — so
relationships can be tracked across the org rather than per-person.

A storage facet for exactly this exists — **but re-read 2026-09-13, it is not
ours, and that changes what it is evidence for.** `AudioPostRecordSchema` still
carries `orgId: z.string().nullable().optional()` and reaching it through
`packages/shared/types/audio.ts` still works, but since #933 that module is a
thin **re-export of `@antiphony/shared`** (pinned exactly at `0.5.0`). The field
is declared upstream — `node_modules/@antiphony/shared/dist/esm/types/audio.d.ts:368`,
under a header calling `authorId`/`orgId` storage-layer facets — so it is
Antiphony's field on Antiphony's record, not a slot this repo authors.

**Which puts it on the wrong side of this row's own decision.** The 2026-08-06
call is that orgs are strictly a Vox Pop access construct and the platform
should have *no* organizations surface. Writing a Vox Pop org id into a platform
record contradicts that just as much as asking for an `?orgId=` filter did — it
is the same tier violation, arriving through a schema field instead of a query
param. So the facet's existence is **no longer an argument for using it**; the
app-tier index below is the design, and this paragraph survives only to stop the
next reader rediscovering the field and drawing the old conclusion from it.

*(Two comments still cite the facet as though this repo owned it:
`organizations.ts:227` and `specs/organizations.md:42`. Neither is load-bearing;
correct them when the index lands.)*

**What used to be filed as two blockers, re-read:**

1. **Nothing writes the facet.** `CreateAudioPostRequestSchema` has no `orgId`
   field, and no BFF write path sets one. Every post in existence has an empty
   facet, so even a perfect read would return nothing. *Still true, still the
   first thing to do — but the write now lands in the app tier's own index
   rather than on the platform record.*
2. **Nothing can query it.** Antiphony's `GET /api/v1/posts` accepts only
   `kind` / `rootAuthor` / `limit` / `cursor` (verified 2026-07-17; the same
   constraint is documented in `replies.ts` for the app-layer reply filters).
   *Still true, and now correctly none of Antiphony's business.*

**The shape that follows from the decision.** The BFF already accepts `orgId` on
`CreatePromptRequestSchema` (`api-codecs.ts:107`) and today drops it on the floor.
Instead of translating it into a platform field, persist it app-side as an
org→post index **in Postgres** at prompt-create, gated by the same
`assertOwnedPrompt`-style ownership check the other write paths use. (*This read
"in Firebase" until 2026-08-31; the BFF's app data moved to Neon in Waves 1–4,
and `organizations-dependencies.ts` already owns `organizations` /
`organization_members` / `organization_invites`, so the index has an obvious
home next to them.*) The org
read then becomes: membership gate (already correct on both routes) → read the
index → hydrate those posts by id. `GET /api/v1/posts/{id}` is an existing
upstream read the BFF already calls (`prompts.ts`, `audio-upload-pending.ts`),
so no new platform surface is needed at either end.

**Cost of doing it this way, stated plainly:** N point reads instead of one
filtered query, and an index the app tier has to keep consistent (a post
deleted upstream leaves a dangling entry — treat a 404 on hydrate as "drop the
row", the same way the composed views already tolerate missing enrichment). For
an org's prompt list — tens of items, not thousands — that's the right trade
against owning a permission concept in a protocol that shouldn't know about it.
The `orgId` facet on `AudioPostRecordSchema` can stay as storage-level
denormalization if it's useful, but nothing should *depend* on the platform
being able to filter by it.

**What this doesn't change:** both org routes still degrade honestly today (see
below), and the membership gate is already the correct gate for the wider
result, so widening the read is a query change, not an auth change.

**Now specified in full: [`specs/organizations.md`](../specs/organizations.md)**
(2026-08-06). This row is phases 1–2 of that spec — write the org→post index on
prompt-create, then serve both org routes from it. The spec also records the
access model the whole feature hangs on (**shared audience, private replies**;
org-shared notes in org context), the `org_people` rollup dimension that makes
orgs aggregate relationship info rather than just contain prompts, and the audit
finding that matters most for scheduling: **there is no org create/manage UI at
all**, so any rollout needs that too.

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

### ~~Mobile telephony ports — call forwarding is unreachable in local dev~~ — ✅ **DONE 2026-10-04**

> **Closed.** `apps/telephony` defaults to `:8092` (beside the BFF's `:8091`),
> `dev:stack` starts it, and both clients point at it: mobile's `.env.example`
> and the fallback in `telephony-client.ts`, and `NEXT_PUBLIC_TELEPHONY_BASE_URL`
> in `apps/web/.env.development`. The web half was missed below: with that var
> unset, the dashboard's call-routing settings called its own origin. Starting
> the dev server also turned up that it **did not boot at all**: two named imports
> from the CommonJS `twilio` package worked under the Worker's esbuild bundle and
> failed under Node's ESM loader. Both are default imports now. The verification
> call still needs real Twilio credentials, so a local config stays `pending`.
> The history below is kept for the reasoning.


Found 2026-08-10 running `apps/mobile` on a physical Pixel against `dev:stack`.
Source-verified, **not** reproduced at runtime — the screen was never opened,
which is exactly why this went unnoticed.

**Three services want two ports, and mobile's call-forwarding settings screen is
the first thing that makes it matter.**

| Who | Port | Set by |
|---|---|---|
| Metro (Expo dev server) | 8081 | Expo default; `expo run:android` also `adb reverse`s it |
| ~~Firestore emulator~~ | ~~8080~~ | **Gone** — `dev:stack` runs PGlite in-process and starts no emulator |
| `apps/telephony` | **8080** | `apps/telephony/src/index.ts:24` — `Number(process.env.PORT) \|\| 8080` |
| `telephonyClient` base URL | **8081** | `apps/mobile/.env.example:21` |

> **Half this row died with the Firebase migration (re-verified 2026-08-31).**
> There is no Firestore emulator any more — `dev:stack` points `DATABASE_URL` at
> an in-process PGlite database, and the repo needs "no JDK, no emulators." So
> the "8080 collides with the emulator" argument is void, and 8080 is now merely
> arbitrary rather than actively wrong.
>
> **The live half is unchanged and is the simpler bug:** the client points at
> Metro. `EXPO_PUBLIC_TELEPHONY_URL=http://localhost:8081` is still the committed
> default in `.env.example:21` **and** the hardcoded fallback in
> `apps/mobile/src/lib/telephony-client.ts:33`, which the original row missed —
> so correcting only the `.env` files leaves a wrong default in source. And
> `dev:stack` still does not start `apps/telephony`.
>
> One thing to fix while in there: `apps/telephony/src/index.ts:24` is still
> shaped for a runtime that no longer exists — `"Bind to the port Cloud Run /
> App Hosting injects via PORT"`, with `start: node dist/index.js`. Cloud Run
> telephony was deleted 2026-08-19; that file is now only the local dev server,
> and its comment should say so.

**Why it was invisible until now.** `telephony-client.ts` shipped with no
consumer — its own header said so. `src/services/call-forwarding.ts:23` records
that it is "`telephony-client.ts`'s first consumer", and that file went in with
the settings build-out. Before it, nothing in the app ever resolved
`EXPO_PUBLIC_TELEPHONY_URL`, so a wrong value cost nothing. The five calls at
`call-forwarding.ts:37,54,72,90,104` now `GET`/`POST`
`/users/me/call-forwarding` against whatever that host is — on a device with
`adb reverse tcp:8081`, that is the Metro dev server, which will answer with
something that is not JSON rather than failing cleanly.

**`dev:stack` does not start `apps/telephony` at all** (see the `dev:stack`
script in the root `package.json` — it runs `packages`, `bff`, `web`, `public`).
So even with the URL corrected there is nothing listening; the route exists and
is mounted (`apps/telephony/src/app.ts:99`), just unstarted.

> **Re-verified 2026-09-13, all four facts unchanged:** `.env.example:21` still
> says 8081, `apps/telephony/src/index.ts:24` still defaults to 8080 under the
> Cloud Run comment, and `dev:stack` still starts exactly `packages`, `bff`,
> `web`, `public`. Worth stating once more, because the row's table does not:
> **the 8080 entry point is the local dev server only.** `npm run dev -w
> @vox-pop/telephony` runs `tsx watch src/index.ts`; the deployed Worker is
> `src/worker.ts` via `wrangler`, which has no port at all. Nothing about this
> row touches production.

**What it needs**, smallest first:
- Give `apps/telephony` a local port that is not 8081. 8080 no longer collides
  with anything, so this is now optional — but a `dev` script setting `PORT`
  explicitly is still the clearest fix, and it costs nothing.
- Repoint `EXPO_PUBLIC_TELEPHONY_URL` in `.env.example` **and** the hardcoded
  fallback in `telephony-client.ts:33` at that port. Note the loopback-vs-LAN-IP rule in `.env`'s own comment still applies —
  this is a port change, not a host change.
- Add telephony to the `dev:stack` `concurrently` list so the screen has a
  backend.

**Cross-check when fixing:** `apps/mobile/.env` is deliberately loopback — the
AT-Proto dev OAuth client only accepts loopback redirect URIs. Not a mistake to
"clean up" while in the file. *(This paragraph also warned about
`EXPO_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST` being deliberately a LAN IP rather than
loopback. Firebase Auth is gone, and the var survives only **commented out** at
`.env.example:41` — so the warning no longer applies, but the line is still there
to confuse the next reader. Delete it while in the file.)*

### Orphaned `otp_sessions` collection — ✅ closed 2026-08-31, the database is gone

Opened 2026-08-12 by credential-collapse phase 4, which deleted
`otp-sessions.ts`, `POST /auth/otp/revoke`, and the `sessionVerifier` branch that
accepted the token. The code side closed the same day; what stayed open was an
**operational** step — the documents were still sitting in the deployed
Firestore, digest-keyed, with no TTL policy, so they would never clear.

**Closed by deletion at a level above the row.** #914 retired the rest of GCP and
states it plainly: *"`vox-pop-audio-rendition` and the Firestore database are
gone."* The collection went with the database. `firebase.json`, `.firebaserc`,
`firestore.rules`, `firestore.indexes.json`, `storage.rules` and
`deploy-rules.yml` are all deleted from the tree, and no `firestore:delete` was
ever run — there was nothing left to run it against.

> **Worth noting for the next row of this shape.** This asked for one careful
> operator command on a human's say-so, and it was resolved instead by a
> migration that deleted the whole store four days later. The row was correct and
> the work was real; it was simply overtaken. When an entry's fix is "one manual
> command against deployed infrastructure," check whether that infrastructure is
> on a decommission path before scheduling the command.

Remaining on GCP after #914, all deliberate: FCM, the Firebase project that hosts
it, Secret Manager, and one storage bucket.

### ~~Local dev identity vs. seed data — a real handle showed `devtester`'s data~~ — ✅ **FIXED 2026-10-04**

> **Cause: none of the three below. It was the phone.** `inbox_cache` has no
> owner column and is merge-only, and sign-out cleared the session and nothing
> else, so the next account on the device rendered `devtester`'s cached
> voicemails while the stub (correctly) returned nothing new. The same gap let
> the `outbox` flush one account's queued edits under the next account's token,
> which made it a real privacy bug and not a dev-only one.
>
> **Fix:** `apps/mobile/src/db/account-scope.ts` records which uid the local
> data belongs to and empties every per-account table, plus the React Query
> cache, before a different uid's session becomes visible. Sign-out keeps the
> data, so the same person signing back in loses nothing. An install from before
> the fix is adopted by the first uid it sees rather than wiped, so a phone
> already showing someone else's data needs one reinstall. Found by reading the
> source; not reproduced on a device. The stub was left alone, as advised below.


Observed 2026-08-10 on a physical Pixel against `dev:stack`: signing in with a
**real Bluesky handle** produced an app populated with `devtester`'s seeded
prompts and replies rather than that account's own.

**The cause is NOT established.** What follows is what the source says; the
contradiction at the end is the actual work.

`dev:stack` sets `VOXPOP_ANTIPHONY_STUB=true`, which swaps the whole Antiphony
platform for an in-memory fixture (`apps/vox-pop-api/src/lib/antiphony-stub.ts`).
That fixture is deliberately keyed to the dev seeder — post ids
`seed-prompt-*` / `seed-reply-*`, author uids `dev-test-user-001` and
`seed-user-jane` — because composition reads the replier identity and the
transcript from app storage, which the seed writes for exactly those ids.

> **Re-verified 2026-08-31, with one premise replaced.** This paragraph named
> `seed-dev-data.mjs` writing Firestore `users/{authorId}` and
> `enrichments/replies/items/{postId}`. That seeder is **deleted**; #912 moved it
> to `apps/vox-pop-api/scripts/seed-dev.ts`, writing Postgres. **The alignment
> this row depends on survived the move intact** — `antiphony-stub.ts:23` still
> documents the same id contract and `DEV_USER = 'dev-test-user-001'`, and the
> list branches are still viewer-scoped on `actingActor`. So the contradiction
> below is unchanged and the investigation is still the right one; only the
> storage under it moved. **So no local session can show real
Antiphony data**: `api.antiphony.dev` is never dialled, and that part is working
as designed, not a data-loss bug.

**But that does not explain the observation.** The stub is viewer-scoped: its
list branches filter `p.authorId === actingActor` (and the inbox feed on
`rootAuthorOf(p) === rootAuthor`), and `actingActor` is the viewer's own uid
(`replies.ts:122,318`). A genuinely distinct identity should therefore have seen
an **empty** app, not `devtester`'s. One of these is true, and finding out which
is the task:

1. The session was still `devtester` — e.g. a session persisted in
   `src/auth/session-store.ts` from an earlier Dev-login tap, so the AT-Proto
   sign-in did not actually replace the acting identity.

   *Updated 2026-08-12:* credential-collapse phase 3c rewrote that store around a
   new `voxpop_session_v2` key and sweeps the old ones on load, so the specific
   mechanism guessed here (a stale `vps_` token surviving a re-login) can no
   longer happen. The hypothesis itself is untouched — a persisted session
   outliving a sign-in is still the cheapest thing to check, and the store now
   holds a JWT whose `sub` can be decoded and compared directly.
2. Local AT-Proto sign-in resolves to the seeded uid rather than minting a
   distinct one.
3. Some read path omits `actingActor` and falls through to an unscoped branch.

(1) is the cheapest to check and the most likely: log the uid the app is
actually carrying, then compare it to `dev-test-user-001`. **Do not "fix" the
stub before knowing** — if the answer is (1), the stub is behaving correctly and
the bug is in session replacement, which would be a real one worth having.

### Mobile audio player vs. the Dot — DECIDED: mobile gets the Dot — `[issue]`

Observed 2026-08-10: `apps/mobile` does not use the **Dot** playback affordance
the web and embed surfaces are built around. It is a **known gap, not a
regression** — mobile was always a rebuild of the design system rather than an
import of it (see `apps/mobile/README.md` § Primitives) — but it had not been
written down as a decision, so recording it here.

> **Decided 2026-08-29 (Brad): mobile should use the Dot player**, with the
> port deferred rather than done now. That settles the product question this
> entry was parked on, so it moves `[doc-only]` → `[issue]`. Nothing about the
> engineering below changed; what changed is that it is now scheduled work
> rather than an open question.
>
> **It is not blocked on § Dot playback dropped seek, speed, and elapsed time**
> — see the sequencing note at the end of this entry for why that turned out
> not to be a dependency.

**What each side has today.** Mobile ships `src/components/AudioPlayer.tsx`: a
circular play/pause `Pressable` and a **linear progress track** with
tap-to-seek and an elapsed/total readout, on `expo-audio`, playing `embed.url`
directly (Antiphony hydration already returns a signed, playable URL). It does
**not** render a waveform — `RecordingWaveform` belongs to `RecordingPanel`, the
*recorder*, and an earlier revision of this entry wrongly listed it here. Web
and embed use the Dot family in `packages/brand-ui/src/components/` —
`AudioDot`, `ListenDot`, `DotMark`, `DotPair`, `ReplyDot`, `DotString`, plus
`dot-metrics.ts` — reached from `PromptDetailPanel.tsx:16` and
`ReplyDetailPanel.tsx:12`.

**Why it is not a port.** `packages/brand-ui` is a DOM component library and
carries its own `MotionProvider` (framer-motion). The mobile import firewall
blocks exactly this class of package for the reason it blocks `packages/ui`:
it typechecks and then fails in Hermes. Bringing the Dot to mobile means
rebuilding it against `react-native-reanimated`, the same way `DashboardListRow`
and the rest of `src/components/` were rebuilt — the layout, the token choices,
and the prop contract port; the implementation does not.

**The open question was product, not engineering** — is the Dot
brand-load-bearing enough that mobile must match it, or is a conventional
transport control the right platform-native answer (the same reasoning that
turned `dropdown-menu` into `ActionSheet`)? **Answered: the Dot.**

**Sequencing: independent of § Dot playback dropped seek, speed, and elapsed
time.** This entry briefly claimed the opposite — that porting the Dot before
that work landed would ship a regression, because mobile's current player has
tap-to-seek and an elapsed/total readout and the Dot has neither. **Brad,
2026-08-29: replies are a couple of seconds long.** At that length there is
nothing to seek within and no duration worth reading out, so those controls are
not load-bearing on either surface and their absence is not a regression that a
user would experience. That entry's own summary already said as much ("Impact
scales with clip length. Fine for a 20-second reply") — the dependency was
overweighted here.

So the mobile port can proceed on its own schedule: reanimated +
`react-native-svg`, with `dot-metrics.ts` as the shared geometry if it can be
made platform-agnostic.

**The one thing to carry across:** build it so the rotary scrub pad can be added
later without a rewrite. When clip length grows (see that entry's trigger), both
surfaces want the same absolute-angle drag, and the mobile version should have
left room for it rather than baking in "progress is display-only".

Until then `AudioPlayer.tsx` stays as it is, and the `@vox-pop/brand-ui` ban in
`apps/mobile/eslint.config.mjs` points here. That ban message used to claim the
Dot was "rebuilt on expo-audio in `src/hooks/use-audio-player.ts`" — a file that
has never existed — which is how a reader would have concluded this gap was
already closed. Corrected 2026-08-29.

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

The last two got a lot cheaper on 2026-08-09: the greeting + extension editors
shipped on both clients, so "shared schema · settings UI" now means *extend*
`packages/shared/types/voicemail.ts` (which already holds the resolution and
eligibility rules both clients read) and add a third block to the Call-routing
screen, rather than establishing either from scratch. An override map is the same
shape of problem as `extensions` — a per-owner map, client-predicted validation,
a cache rebuilt by a shared applier — so `applyExtensionChange` /
`validateExtension` are the pattern to copy, not just the guard.

**Open decisions before build:** precedence (caller-override > group > default);
whether a personalized caller still sees the DTMF extension menu (probably yes —
the override only changes the default they land on); E.164 normalization must
match what `resolveCallerUid` / `by-phone` use, or overrides silently miss.

**Groups:** short-term a flat `groupId → { members[], postId }` map on the same
doc is simplest and testable now; the coherent long-term home is the **People**
model (`people/{ownerUid}/items/{personUid}` already resolves phone→person) as a
CRM-tag concept, which ties into the people-enrichment work now on the BFF.

**Trigger: FIRED 2026-08-05** — telephony is live end-to-end, verified by real
calls landing as reply posts
([§ Telephony in the archive](archive/tech-debt-resolved-2026H1.md#telephony--deployed-wired-and-verified-by-real-calls---closed-2026-08-05)),
so the "working voicemail path" this refinement sits on top of now exists. It is
still **unscheduled** — floated by Brad 2026-07-24 and never picked up — but it is
no longer *blocked*. Promote it out of `[doc-only]` when it's wanted.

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

> **The private-post mechanism now exists in alpha, and still does not unblock
> this (checked 2026-08-21).** AT Protocol's permissioned-data work shipped as
> **"atproto spaces"** — SDKs, a sample app, a hosted dev PDS, a tagged
> `pds-spaces-alpha` image. Three reasons it doesn't move this entry, analysed in
> full at [`specs/organizations.md`](../specs/organizations.md) § 11: (a) a space
> is **access control, not confidentiality** — records in it are unencrypted and
> readable by the hosting server and every app admitted to the space, which is
> the same leak this entry is avoiding, just with a smaller audience; (b) it is
> alpha, explicitly not for production, with breaking changes and schema changes
> *without clean migrations*; (c) where the audio lives and who may sync it is a
> platform-tier fact, so adopting spaces would be a
> [`bbthorson/antiphony`](https://github.com/bbthorson/antiphony) decision, not
> one taken here. Re-check when spaces leave alpha **and** a product need (gated
> or subscriber-only audio) actually wants a non-public data plane.

### Dot playback dropped seek, speed, and elapsed time — parked on clip length — `[doc-only]`

> **Re-triaged 2026-08-29 (Brad): `[issue]` → `[doc-only]`.** Replies today are
> **a couple of seconds long**. There is nothing to seek within, no meaningful
> speed to vary, and no duration worth reading out at that length — so none of
> the three missing controls is a regression a user currently experiences, and
> the play/pause the Dot does offer is the whole interaction. This entry's own
> "Impact scales with clip length" line was already saying this; what was
> missing was the fact about how long clips actually are.
>
> **The trigger is podcast-length audio.** When replies grow past roughly a
> minute — long enough to want to skip forward, resume from the middle, or see
> how long it runs — this becomes real work again and the direction below (the
> rotary DJ-pad, absolute-angle mapping, a11y contract) is already decided and
> waiting. Per this file's triage tags, a deferral gated on a product trigger is
> `[doc-only]`: **do not open an issue until clip length moves.** Everything
> below is preserved for that day.
>
> This also un-blocked § *Mobile audio player vs. the Dot*, which had been
> sequenced behind this entry on the assumption the controls mattered now.

Found 2026-07-28 during a dead-code sweep, by comparing the orphaned
`apps/web/src/components/audio/AudioPlayer.tsx` against the `ListenDot` that
superseded it. **This is a real capability loss, not an artifact of the dead
file** — it applies to every playback surface shipping today, and matters from
the moment clips get long.

`ListenDot` (`packages/brand-ui/src/components/ListenDot.tsx`) is a play/pause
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

**Impact scales with clip length — and this is the whole triage.** Fine for a
20-second reply, and a non-issue at the couple-of-seconds replies actually run
today; for a multi-minute voicemail there is no way to skip forward, resume from
the middle, or see how long it runs. Non-sighted and keyboard-only users have no
playback control beyond play/pause — which is an acceptable ceiling on a
two-second clip and not on a twenty-minute one.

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
the circle — and belongs in `packages/brand-ui` beside `ListenDot` /
`HairlineRipple` / `CaptureSweep`, whose conic-gradient progress sweep is the
thing being dragged.

**The drag mapping is decided (Brad, 2026-08-06): absolute angle.** Pointer angle
around the dot *is* the position — 12 o'clock is 0:00 and one full revolution is
the whole clip — so the conic progress sweep and the finger always agree, and
what you see is literally what you grab. The alternative (a relative turntable,
where each degree scrubs a fixed number of seconds regardless of clip length) was
considered and rejected for breaking that correspondence. Known cost, accepted:
angular precision falls as clips get longer (~0.5s per degree on a 3-minute
voicemail). If that bites, the escape hatch is the iOS-scrubber trick — dragging
outward from the dot's edge stretches the arc so the same angular motion scrubs
less time — added on top of the absolute mapping rather than replacing it.

**Carry the a11y contract forward, since it's the part that doesn't rebuild
itself.** `role="slider"` is value-based, not geometry-based, so a knob is still a
slider to a screen reader. Reproduce: `aria-valuemin`/`valuemax`/`valuenow`, an
`aria-valuetext` reading `"1:04 of 3:20"`, and a keyboard map (arrows nudge ±5s,
Home/End jump to start/end) so the pad isn't pointer-only. Speed control and the
elapsed/total readout are separate decisions and need no rotary work.

**One less thing in the way (2026-08-06).** The convergence pass closed, so the
pad only has to be built **once**: `ListenDot` is now the single playback
component (ReplyDot's review phase renders it too), `packages/brand-ui` has a
vitest setup to write the rotary math's tests into, and control geometry is
centralized in `dot-metrics.ts` — a knob's hit area belongs there rather than as
a fourth set of hardcoded numbers. See
[§ Closed 2026-08-06](archive/tech-debt-resolved-2026H1.md#-closed-2026-08-06).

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

Not the old player's full error state: there's still no distinct retry
*control* — pressing the dot again is the retry. It **is** unit-tested now
(`ListenDot.test.tsx` covers all three rejection classes), and the convergence
pass found that the notice itself was invisible in production: it renders below
the dot, and `DotMark` clips it. Consumers now take it through an `onError` sink
and render it outside the circle.

### Org tier billing reconciliation — `[backfill-pending]`

> **Default fixed 2026-08-13.** New orgs now mint at `tier: 'free'`
> (`packages/hosted/services/organizations.ts`; schema default also flipped).
> What remains is the orgs created *before* that flip.

New orgs used to be created at `tier: 'business'` — the entry-level **paid** org
tier — on the reasoning that orgs are a business→enterprise product. But
`POST /api/v1/organizations` is ungated and there is no Stripe wiring, so every
org ever created landed at `business` with no
`stripeCustomerId`/`subscriptionStatus`: it *looked* paid and wasn't. The
`organizations.create` gate in `docs/features.yaml` could not be built on top of
that — a paid feature whose own record defaults to the paid tier admits
everyone — so the default was flipped first.

**Still outstanding:** orgs written before 2026-08-13 still carry
`tier: 'business'`, and there is no signal distinguishing them from an org that
actually paid (no org has). Since org `tier` is read nowhere that enforces
anything today, impact remains zero — but the reconciliation must happen before
the first org-tier gate reads the field, not after.

**The fix, when billing lands:** treat `business` with no active
`subscriptionStatus` as unpaid, or one-shot backfill those docs to `free`. The
backfill is the safer of the two, because it leaves the field meaning exactly
one thing. Tie to the future `apps/billing/` service and the org-creation gate.

### AI enrichment is never backfilled on upgrade — `[issue]`

`enrichment.ai-metadata` is gated **ingest-side** (2026-08-13): when the prompt
author isn't `creator_pro`, `runReplyEnrichment` skips the Gemini call entirely
and writes `aiStatus: 'gated'`. That is the correct shape — it honours the
`compute_cost` rationale instead of paying the bill and hiding the result — but
it has a consequence the read-side alternative would not have had.

**Nothing re-scores those replies when the account upgrades.** A creator who
pays gets enrichment on new replies and permanent blanks on everything from
before, with no in-product explanation of the difference.

The recompute path already exists — `runReplyEnrichment(postId, { force: true })`
re-scores a single reply — so this is a job, not a redesign:

1. On a `free → creator_pro` transition in `setUserTier`, enqueue a backfill for
   that uid's replies at `aiStatus: 'gated'`.
2. Bound it. A creator with thousands of banked replies is exactly the customer
   most likely to upgrade, and an unbounded fan-out of Gemini calls on the
   *first* paid conversion is a bad first invoice.

**Trigger: before the tier is purchasable.** Today every grant is manual
(`scripts/grant-tier.mjs`), so the population is one operator-chosen account at
a time and a `--backfill` flag on the script would do. The moment Stripe can
flip the field without a human, this stops being cosmetic. The first paying
customer is also the first person to notice.

### `CallForwardingConfig.tier` → `numberKind` — `[issue]` — part 1 of 2 done 2026-10-04

> **Part 1 shipped (code only, no data change).** `numberKind: 'shared' |
> 'dedicated'` is the field. Telephony writes both names and reads either
> (`numberKindOf` in `packages/shared/types/records.ts`), its setup route
> accepts either in the body, the BFF's `findUidByDedicatedNumber` matches
> either, and web and mobile send and render `numberKind`. Both names are kept
> because the BFF and telephony Workers deploy as separate jobs.
>
> **Part 2, still open:** a migration that rewrites every telephony row's
> `settings` (`paid` → `dedicated`, anything else → `shared`, `tier` dropped)
> and re-scopes `connector_configs_telephony_voxpop_key` to `numberKind =
> 'dedicated'`, in one transaction; then delete the legacy reads and writes,
> `grant-tier.mjs`'s `--tier paid` rejection, and the `system-users.test.ts`
> case. Rehearse it on a Neon branch first: record the per-`tier` row counts,
> migrate, confirm the counts and that each verified dedicated number still
> resolves. Merge only after part 1 is live on both Workers.


Three unrelated fields are named `tier`:

| Field | Values | Means |
| :--- | :--- | :--- |
| `UserRecord.tier` | `free \| creator_pro` | the plan — **what every gate checks** |
| `CallForwardingConfig.tier` | `free \| paid` | shared vs. dedicated **number** |
| `OrganizationRecord.tier` | `free \| pro \| business \| enterprise` | the org's plan |

Conflating the first two produced the August 2026 PR that claimed telephony was
gated when nothing in the tree read `UserRecord.tier`. The cost is still being
paid in workarounds: `scripts/grant-tier.mjs` rejects `--tier paid` client-side
with a note explaining it belongs to a *different record*, and
`system-users.test.ts` has a case asserting the API refuses it, both of which
exist only because the name is wrong.

**The fix:** rename to `numberKind: 'shared' | 'dedicated'`, which also drops
the `free`/`paid` vocabulary that invites the confusion in the first place.

**Why it *was* deferred:** it needed a dual-read window (write both, read
either, migrate, drop) and a Firestore composite-index change —
`findUidByDedicatedNumber` predicates on the field, and that query resolves
inbound calls to a user. Getting it wrong drops live calls.

> **That reason evaporated with the Postgres port (noted 2026-08-31).** There is
> no Firestore and no composite index. Migration `0002` records that
> `call_forwarding` is *deliberately not a table* — the data lives at
> `connector_configs/{uid}/items/telephony`, and both reverse lookups are **jsonb
> expression indexes** on `settings`/`status`. So the rename is one
> `UPDATE … jsonb_set` plus an index redefinition in a single transaction, not a
> dual-read window against a live index.
>
> **The risk statement still stands and is the real reason to be careful**:
> `findUidByDedicatedNumber` resolves inbound calls, so getting it wrong drops
> live calls. But that argues for a rehearsal on a Neon branch — which is a
> copy-on-write clone of production — not for indefinite deferral. This is now a
> small, cheap, well-fenced job whose cost is still being paid in workarounds
> (`grant-tier.mjs`'s client-side rejection and the `system-users.test.ts` case
> that asserts it).

> `docs/feature-gates.md` has pointed here for this entry since it was written;
> until 2026-08-13 there was nothing here to point at. The markdown link checker
> validates that the *file* exists, not the section, so the dangling reference
> survived review.

### The upsell links to a plan nobody can buy — `[issue]`

`FeatureUpsell` ends every gate refusal with **"See plans →"** to `/pricing`.
Creator Pro on that page is `comingSoon: true` with `price: null` and
`ctaHref: null` (`apps/public/src/copy/plans.ts`), so the journey is:

> hit a gate → read a good upsell → click through → **"Coming Soon"**, no price,
> no button, no way to proceed.

Introduced knowingly with the gates on 2026-08-13 — the alternative was gates
with no upsell at all, which is worse — but it is a dead end and should not
outlive the pre-beta window.

**Two ways to close it,** and they are not equivalent:

- **Real purchase.** Restore price/period/CTA on the plan and wire Stripe. The
  actual fix; blocked on `billing.subscriptions`.
- **Honest interim.** Have the upsell say so — "Creator Pro isn't on sale yet"
  with a waitlist or a mailto — rather than implying a purchase page exists.

The second is a few hours and removes the broken promise. Worth doing *now* if
Stripe is more than a couple of weeks out, because the current copy makes the
product look like it takes money and then doesn't.

### Passkeys — `[doc-only]`

**Spec:** `specs/drafts/auth-passkeys.md` — design re-derived against the
`AuthPort` (passkey sign-in as a `{ method: 'passkey' }` `SignInOptions` variant;
registration as a Settings-scoped helper). No code lands until product asks.

### Upload scanning (ClamAV) — `[doc-only]`

**Spec:** `specs/future/upload-scanning.md`. Recommended approach documented. Not
urgent for beta.

### Embed widget carve-out (Phases 2–4) — `[doc-only]`

**Spec:** `specs/drafts/embed-widget-carve-out.md` — Phase 1 shipped
(`apps/embed/` + `packages/brand-ui/` exist); Phases 2–4 deferred.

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

**Trigger fired 2026-08-08** — the `(focus)` pages were reported as very slow.
The cause turned out **not** to be this paradigm. Two measurements:

1. **Both tiers were scaled to zero.** *(Historical — re-read 2026-09-13. Both
   knobs named here are gone: there is no `apphosting.yaml` in the tree, App
   Hosting is retired, and the BFF is a Worker with no `minScale`. Workers have
   no equivalent cold-start-to-zero problem, so the measurement stands as the
   reason this row is not about the read paradigm — not as a thing to re-check.)*
   `apphosting.yaml` had `minInstances: 0`,
   and the Cloud Run BFF had no `minScale` annotation at all (the deploy
   workflow never passed `--min-instances`, so it inherited the default of 0).
   For a single-creator product the stack is idle almost always, so a resumed
   session paid **two cold starts in series** before first byte. Fixed by
   pinning both to 1. Warm, the BFF answers `/health` in 80–170 ms.
2. **Collapsing `(focus)` into `(dashboard)` would not have helped.** The BFF
   call count is identical either way — 2 — because `requireProfile` is React
   `cache()`-wrapped and already dedups across layout + page within one request.
   The group boundary costs a client-side layout remount, which is cheap
   (the auth adapter is a module singleton that survives it — that was
   `getFirebaseAuthAdapter()` when this was written and is
   `getSessionTokenAdapter()` now; the property the argument needs is unchanged). Chrome is
   derived from group membership in `use-layout-variant.ts`, so moving pages
   between groups is a **UX** change, not a perf one.

**One hazard, for whoever picks this up:** the obvious next step — caching the
`getCachedUserByUid` read, which is `cache: 'no-store'` today — **breaks
onboarding** if done with a plain TTL. `(dashboard)/layout.tsx` redirects to
`/onboard` when `profile.handle` is missing, and that un-onboarded profile is
what gets cached. Claiming a handle then lands back on `/`, reads the stale
cached profile, sees no handle, and bounces to `/onboard` again — a redirect
loop lasting the whole TTL. A tag-based bust is the correct shape, but note
apps/web has **no server-side profile-write path** to bust from: profile writes
go browser → BFF directly (`authenticatedApi.patchData('/users/me')`), and the
"No Server Actions" rule stands. Busting the tag needs a new same-origin route
the browser pings post-write — auth'd and rate-limited, since it is a
cache-invalidation endpoint.

---

## Open Design Questions — `[doc-only]`

Decisions needed before implementation can start. Record the decision here when
made; don't open an issue.

> ⚠️ **The "Where it lives" column is partly wrong, found 2026-09-13.**
> `specs/data-separation.md` has **8 sections**, not 13 — so the `§ 13` that #1,
> #4 and #5 all point at does not exist, and neither does the "§ Where it lives"
> #2 cites (§ 5 is *Directory Layout*). The questions are real; only the
> pointers are dead. They most likely refer to an "Open Questions" tail that was
> trimmed out of that spec at some point. **Fix the citations when you answer
> one of these, not before** — chasing them now is archaeology, and the question
> text below is self-contained enough to act on.
>
> **#1 also needs restating on its own terms.** *"Two Firestore reads per
> record"* describes a datastore this repo no longer uses. The shape of the
> question survived the migration and arguably got sharper: a composed read is
> now **one HTTP call to Antiphony plus one Postgres read** for the app
> enrichment, which is a network hop rather than two reads against the same
> store. Still worth measuring before optimizing; measure the right thing.

| # | Question | Where it lives |
|---|----------|---------------|
| 1 | **Read-path latency** — Two Firestore reads per record (canonical + enrichment). Worth measuring before optimizing. | `specs/data-separation.md` § 13 |
| 2 | ~~**Identity-merge deployable threshold** — When does `apps/relationships/` earn its own service?~~ **Answered 2026-07-25:** it doesn't. The extracted service was never deployed and folded into the BFF; CRM meets none of the § 5 extraction heuristics. | `specs/data-separation.md` § Where it lives |
| 3 | **Embed widget Phase 2–4** — Snippet generator, OAuth popup, AT Proto sign-in. When do these get prioritized? | `specs/drafts/embed-widget-carve-out.md` |
| 4 | **API gateway** — Programmatic POST access: direct on the BFF or build `apps/api-gateway/`? *Answered for reads 2026-10-04: direct on the BFF, via personal API keys and the `api` session audience (§ Data export). A gateway earns its place only once third parties call us.* | `specs/data-separation.md` § 13 |
| 5 | **Partial enrichment failure** — Serve `partial-with-null` or `500` when a tier-2 enrichment read fails? | `specs/data-separation.md` § 13 |
| 6 | **Auth adapter swap mid-session** — Can the adapter change while a session is live? | `specs/auth-architecture.md` § Future Work |
| 7 | **Route consolidation** — Move `/settings` + `/prompts/new` from `(focus)` into `/dashboard/*`? Semantically cleaner, BUT any shift MUST preserve the 2026-06-04 hard auth boundary — **whose stated reason is now void, and which is worth keeping anyway (re-read 2026-09-13).** "Heavy Firebase SDK off anonymous routes" stopped being the argument at identity phase 1: `AuthenticatedProviders` no longer injects a Firebase adapter, and the `firebase/auth` chunk is gone from the path. `firebase/app` + `firebase/messaging` do survive, for FCM — but only behind `NotificationManager`, which is already inside the authenticated group, so moving routes *into* `(dashboard)` cannot drag them onto an anonymous route. The boundary's surviving justification is the ordinary one (an unauthenticated route should not mount authenticated providers at all), which is weaker than the bundle-weight argument it replaces. **Re-derive it before citing it.** Don't move `/onboard` (pre-auth route). *(2026-07-26: `/prompts/new` now exits into `/?tab=prompts&promptId=…`, so the create flow already terminates inside the dashboard — the seam is only on the way in. Still not a reason to move it; the auth boundary is the whole point of the group.)* | this doc + `docs/README.md` |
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

### Workers Builds: `modified_on` is not a deploy, and every branch push builds five projects — `[issue]`

Opened 2026-09-13, from "why isn't Cloudflare serving traffic from our latest
build?" **The premise was false in an instructive way**, and the diagnostic is
written down here because it will otherwise be re-derived from scratch.

#### `modified_on` moving is NOT evidence of a deploy

All five Vox Pop Workers reported `modified_on` within 90 seconds of each other
on 2026-09-13, hours after the last Actions deploy:

| Worker | `modified_on` (UTC) | Worker tag (`external_script_id`) |
|---|---|---|
| `vox-pop-embed` | 14:49:53 | `10342a04532e41d59b9457f58e25a3ca` |
| `vox-pop-api` | 15:16:07 | `d8f670b4f23d4f4dacccfcc23d249499` |
| `vox-pop-public` | 15:16:13 | `1c3c0fc4bc384b1d8b0ae3dad0c38ed2` |
| `vox-pop-telephony` | 15:16:48 | `ee5696a7d6f94b3b9dfb1e3d8dbb3d1a` |
| `vox-pop-inbox` | 15:17:33 | `dbec64704d0c4e13b55ed3f0d818cd67` |

Nothing deployed. Those are **`wrangler versions upload`** runs triggered by
pushes to a working branch — Cloudflare's documented default non-production
branch deploy command, which "uploads a new Worker version only" and does not
promote it. `modified_on` bumps for a version upload exactly as it does for a
deploy, so **the dashboard can show fresh activity on every Worker while the
active deployment is weeks old, and that is the intended steady state** since
the 2026-08-18 change described in `.github/workflows/deploy.yml`.

> **The one authoritative answer to "what is live" is the version endpoint**,
> not a timestamp and not a dashboard build list: `/api/version` on inbox and
> public, `/version.json` on embed, `/health` on the BFF and telephony. They all
> report `{ sha, deployedAt }` from a deploy-time `--var`, which is why
> `.github/actions/assert-deployed-version` can check all five with one
> assertion. **A `sha` of `dev` there is a red flag**: it means the running
> version was built without the deploy-time stamp, i.e. a `versions upload` got
> promoted, which would also mean branch code can reach production.

**Corollary for the build failures.** A red Workers Builds run on a branch
costs the preview URL and the early signal — **nothing else.** It cannot affect
production, because that path stopped deploying four weeks ago. Diagnose a
production problem from the Actions deploy run and the version endpoints.

#### The spend: one push, five builds

Non-production branch builds are **enabled on all five projects**, and none of
them has watch paths scoped to what it is built from — so a push touching only
`docs/` rebuilds `apps/web` (the slowest), `apps/public`, `apps/embed`, the BFF
and telephony. Three pushes on 2026-09-13 produced builds across all five.

That is the same class of spend that **exhausted the Actions quota in August**
and blocked this repo's own deploys for four days — just on a different budget.

**The fix is configuration, not code, and the correct values already exist in
this repo.** `deploy.yml`'s `decide()` function encodes exactly the
right per-app patterns; they need mirroring into each Worker's **Settings →
Build → Build watch paths**:

| Worker | Include |
|---|---|
| `vox-pop-inbox` | `apps/web/**`, `packages/**`, `package.json`, `package-lock.json` |
| `vox-pop-public` | `apps/public/**`, + the same shared set |
| `vox-pop-embed` | `apps/embed/**`, + the same shared set |
| `vox-pop-api` | `apps/vox-pop-api/**`, + the same shared set |
| `vox-pop-telephony` | `apps/telephony/**`, + the same shared set |

*(`.github/**` is in the workflow's `SHARED` pattern but must NOT be in the
watch paths: it is a build input for Actions, not for Workers Builds.)*

Then decide per project whether preview URLs are worth a build at all —
**Settings → Build → Branch control → "Builds for non-production branches."**
They earn their keep on the visual surfaces (`inbox`, `public`, `embed`) and
much less on `telephony`, whose behaviour is driven by inbound Twilio calls that
a preview URL cannot exercise.

> **This config has an API, which is the part worth acting on.**
> `deploy.yml`'s standing complaint is that Workers Builds settings live
> "only in the Cloudflare dashboard: invisible to code review, unversioned, and
> impossible to gate on CI." That is **no longer strictly true** — there is a
> Workers Builds API, and each Worker has up to two triggers (production and
> preview), each carrying its build command, deploy command, env vars and branch
> configuration, addressed by the Worker **tag** rather than its name. The tags
> are in the table above.
>
> So the unversioned-config problem is solvable: a checked-in script that reads
> or asserts each trigger would put the settings under review, and would have
> caught both the deploy-command drift this row is about *and* the watch-path
> gap. **Worth doing before the next "why did that deploy?" investigation, not
> after.** Scope it as an assertion first — reading and diffing is safe;
> writing config from CI is a bigger decision.
>
> ✅ **That script exists as of 2026-09-24:
> `scripts/workers-builds-config.mjs`.** It resolves each Worker's tag by name,
> diffs `path_includes` against the per-app patterns `decide()` already uses,
> and flags any trigger whose `deploy_command` has drifted back to a bare
> `wrangler deploy`. Read-only by default; `--apply` writes the watch paths.
> It is deliberately **not** in CI — it needs a Cloudflare token and talks to a
> third-party API, so as a required check it would fail PRs for reasons
> unrelated to the PR.
>
> **It has not been run against the account yet**, so the dashboard is still
> unscoped and the spurious cross-app red ✗ on pull requests continues until
> someone runs it with a token.

### Expo SDK 55 drift, and the dependabot hold that is waiting on you — `[issue]`

Opened 2026-09-15. **This row exists to be closed**, and it will not close
itself: `.github/dependabot.yml` now ignores the entire Expo / React Native
ecosystem, and nothing will remind you except this entry.

#### ⏰ The trigger

**When the `apps/mobile` build is finalised** (see `apps/mobile/README.md`
§ What is built vs. TODO — `expo-contacts` import, the screening allowlist, and
the sync engine's `screening` flush branch were the open items when this was
written; **all three are now built (2026-10-06)**, so this trigger is live —
what remains in the README is the Phase 2 work, which does not block it):

1. Decide the target SDK — staying on 55 is a legitimate answer.
2. `cd apps/mobile && npx expo install --fix`, which raises the whole ecosystem
   to that SDK's expected versions **together**. That is the supported move; a
   package at a time is not.
3. Resolve the two off-SDK packages below.
4. **Delete the expo/react-native block from `.github/dependabot.yml`.** Leaving
   it is how a hold becomes a permanent freeze nobody remembers choosing.

#### Why the hold, when the groups already excluded these

The `exclude-patterns` on `production-minor` and `development` keep the RN/Expo
ecosystem out of the grouped sweeps, for the 0.x-minor-is-breaking reason
documented there. **That was never sufficient.** Excluded-from-group still means
one PR per package, and Expo versions its ecosystem in lockstep with the SDK —
so a single-package bump is not version currency, it is a partial SDK migration
applied to an app whose build is not finished.

It had already happened twice by the time this was written, both through PRs
reviewed for something else entirely.

#### Progress — 2026-10-06: aligned within SDK 55, not moved off it

Every `expo-*` / `react-native-*` range in `apps/mobile/package.json` now matches
`expo/bundledNativeModules.json` for the installed SDK 55 — which is what
`expo install --check` compares against, read offline because `api.expo.dev` was
denied by the session's network policy. That fixed `expo-web-browser`
(`~57.0.2` → `~55.0.18`) and swept the dozen patch-behind packages. `tsc`,
`eslint` and all 484 mobile tests pass; **nothing was run on a device.**

Still open, and deliberately not done blind:

1. **`react` 19.3.0 vs the SDK's 19.2.0** — the monorepo decision below.
2. **Moving to SDK 56/57** (`latest` on npm is 57). That is a React Native
   upgrade and a native rebuild, and `expo install --fix` needs `api.expo.dev`.
3. **The dependabot hold stays.** Step 4 below is for after (1) and (2) are
   settled and a device build has been run, not before.

#### The two packages already off-SDK (as found 2026-09-15)

The first row below is fixed as of 2026-10-06; the `react` row is not.

`npx expo install --check` in `apps/mobile` is the authority here. As of
2026-09-15 it reports:

| package | installed | SDK 55 expects | how |
|---|---|---|---|
| `expo-web-browser` | `57.0.2` | `~55.0.20` | #948, merged alone — two SDK majors ahead of every sibling |
| `react` / `@types/react` | `19.3.0` | `19.2.0` / `~19.2.10` | #965, the production-minor sweep — the bump was read for its web packages |

The `react` one needs a decision rather than a revert: it is **hoisted**, so
apps/web is on `^19.3.0` too, and pinning mobile back means deliberately
splitting react across the monorepo. Note `react-native@0.83.10`'s own peer is
`^19.2.0`, which `19.3.0` satisfies — so this is Expo's doctor saying *"may not
work correctly"*, not a demonstrated break. Do not let that make it invisible:
it is exactly the kind of thing that is fine until the day it is not.

The dozen `expo-*` packages a few patches behind their SDK 55 line are **not**
listed here on purpose. They are routine, and `expo install --fix` sweeps them
up in one go at step 2.

#### Nothing in CI asserts any of this

`apps/mobile`'s tests (457, green) and `tsc --noEmit` both pass with the versions
wrong, because neither knows what an SDK is. `npx expo install --check` is the
only thing that does, and it is not wired in — so this check is manual until
someone makes it otherwise. That is the same shape as the two guards added in
#978/#979: the failure was real, ordinary checks were green, and the fix was a
test that asserts the invariant directly.

### Code and config that assert a retired architecture — ✅ closed 2026-09-13

Opened 2026-09-13, **widened the same day** after Brad observed *"we shouldn't
have apphosting.yaml anymore."*

**He is right, and the file is already gone** — no `apphosting*.yaml` anywhere
in the tree, confirmed. But the *mental model* it belonged to was still embedded
in **~19 sites**, and three of them stated it in the present tense, which is what
made this a row rather than a tidy-up.

> ✅ **FIXED the same day — all of it, in this PR.** Sixteen comment and config
> corrections across nine files, zero behaviour change: `lint`, `typecheck`, and
> both Cloudflare builds (`build:cf` for `apps/web` and `apps/public`) all exit
> 0. Kept here rather than archived because the *table* below is the useful
> part — it is the inventory of what a retired architecture leaves behind, and
> the next decommission should expect the same shape.
>
> **One of the sixteen was not a stale comment but a broken one.** The header of
> `apps/telephony/wrangler.jsonc` had been half-corrected by an earlier pass and
> left mid-sentence — *"What that comment used to call the / rollback path,
> exactly as apps/web kept its App Hosting backend."* A previous fix removed the
> subject and left the predicate. Worth noting as its own hazard: a partial
> correction reads as prose and survives review, where a deleted line would not.

Worst first:

| Where | Says | Actually |
|---|---|---|
| `apps/web/src/lib/atproto/redirect-error-shim.ts:33` | "On Firebase App Hosting — **still the live host** — nothing is patched and `globalThis.fetch` is the untouched original." | Inverted. `apps/web` runs on workerd, so the shim **always engages** in production — it is the only path, not the dormant one. A reader deciding how much care this wrapper deserves is told the opposite of the truth, and it wraps *every* `fetch` in the isolate. |
| `apps/web/wrangler.jsonc:12` | "The Firebase App Hosting backend is **deliberately still running** at `A 35.219.200.205` as the rollback path (Phase 5). **Do not stop it before the Phase 6 soak.**" | Phase 6 completed 2026-08-15; App Hosting is fully retired and there is no rollback backend. The comment instructs the reader not to do a thing that is already done, and names an IP that no longer serves. |
| `apps/web/wrangler.jsonc:118` | justifies `CLIENT_IP_SOURCE` being opt-in rather than auto-detected "while the App Hosting origin is still directly reachable" | That origin is gone, so the **stated** reason for a security-relevant design choice is void. The choice is still correct on the general argument (a fallback rule is a bypass on any directly-reachable ingress) — but a reason that has expired invites someone to "simplify" it. Fix the reason, keep the behaviour. |

Then the merely-stale references, which are honest history and only need a word:
`apps/web/next.config.mjs:198` and `apps/public/astro.config.mjs:33` source env
vars "from `apphosting.web.yaml`"; `PublicPrompt.tsx:311` explains a runtime
behaviour by `apphosting.prompts.yaml`; `apps/telephony/wrangler.jsonc:7` and
`worker.ts:7` cite "exactly as `apps/web` kept its App Hosting backend" as a
live precedent for their own rollback path. `client-ip.ts` is **fine** — its App
Hosting paragraph is explicitly past-tense and explains why
`TRUSTED_PROXY_HOPS` defaults to 2.

**One dead knob worth a second look while in there:** `TRUSTED_PROXY_HOPS`
defaults to `2` for a GCLB+GFE chain that no longer fronts anything, and
`apps/web/wrangler.jsonc` pins it to `"0"` as rollback insurance for an ingress
that cannot come back. Neither is read under `CLIENT_IP_SOURCE=cf`. Harmless
today; misleading the day someone changes `CLIENT_IP_SOURCE`.

And three comments naming other retired things, found the same way:

| Where | Says | Actually |
|---|---|---|
| `apps/web/src/components/layout/AuthenticatedProviders.tsx:18` | sign-in "hands the browser an opaque `vps_` bearer" | Credential collapse retired the `vps_` token; the browser gets the session JWT pair. Every *other* `vps_` mention in the tree is correctly past-tense — this one is not. |
| `apps/vox-pop-api/src/adapters/inbound/rest/prompts.ts:54` | cites "the frozen reference `apps/core-api` handler" | `apps/core-api` was deleted in Stream 4 E2. The claim it supports (nothing wired org attribution through) is still true; the evidence is now only in git history. |
| `apps/telephony/src/index.ts:23` | "Bind to the port Cloud Run / App Hosting injects via `PORT`" | Both are retired. This is the local dev server; the deployed artifact is `src/worker.ts`. Already noted under § Mobile telephony ports — listed again here so the set is in one place. |

**Why a row rather than a drive-by fix:** the pattern matters more than the
instances. #940–#941 corrected a batch of "deploy-shaped lies" in docs and
workflows; these are the same class in code comments, and nothing gates them.
The tell is that the registry found these only because someone re-read the tree:
`apphosting.yaml` being deleted is greppable and got done, while nineteen
comments describing what it *meant* survived the deletion. **Deleting the
artifact is not retiring the architecture.** If more show up, that is the signal
to consider whether something *can* gate them, not to keep extending this row.

### Recorded decisions

- **`replyCount` stays stored, and is reconciled on demand — not derived, not
  polled (2026-08-16, engineering).** `prompt_app_state.reply_count` for
  `3miadskrlc2n3` read 9 against a thread of 10. Asked whether the counter should
  be reconcilable at all. Verdict: **keep the stored counter, keep a repair tool,
  add no scheduled job** — and the reason is that the obvious diagnosis was wrong.

  *What actually happened.* Not the swallowed increment. The counter landed on
  2026-07-03 (dc696f7e, F2) **with no backfill of the replies that already
  existed**, so it started at zero and counted forward. Decoding the thread's ten
  reply TIDs: one is from 2026-04-11, nearly three months before the counter
  existed; the other nine all postdate it. Nine post-counter replies, counter
  reads nine. The most recent reply (2026-08-16T14:39:53.834Z) is accounted for
  too — the source document's Firestore `updateTime` was 14:39:54, one second
  later — so the increment path was working right up to the cutover. The Wave 1
  backfill then copied a faithful 9. **A one-time seeding gap, not drift.**

  *Why not derive on read.* This is blocked upstream, not merely expensive.
  Antiphony returns no reply count on any endpoint the BFF can reach:
  `GET /posts/{id}/replies` is a paginated list of *direct* replies, and
  `GET /posts?rootAuthor=<uid>` is a paginated feed. Deriving the number means
  paginating a thread. The prompt **list** views (`prompts.ts`, `organizations.ts`)
  batch `getPromptAppStates` precisely so a page costs one round trip; deriving
  would make a 20-prompt page cost 20+ upstream paginated scans. The counter
  exists *because* `AudioPostView` has no counter — that is the whole argument in
  the adapter header, and it still holds.

  *Why not a periodic reconcile.* Measured drift from the best-effort swallow in
  `lib/reply-creation.ts` is **zero** across nine replies and six weeks. A cron
  would be standing machinery guarding a failure that has not yet occurred once,
  against a single production user. Consistent with § *prefer simple over CI*:
  for low-frequency ops, a one-command script beats a scheduled job.

  *Why not "accept drift, document as approximate."* The number renders beside a
  thread the owner can count by hand. It is not a statistic with a tolerance; a
  visibly wrong count is a correctness bug, so a repair path has to exist.

  *What shipped.* `scripts/fix-reply-count.ts` +
  `npm run fix:reply-count:prod -w @vox-pop/api` — guarded on the expected
  current value, so a re-run is a no-op and a concurrent reply makes it refuse
  rather than clobber. Ran it: 9 → 10, confirmed through the adapters with
  `verify:wave1:prod` before and after.

  **Trigger to revisit:** a *second* unexplained discrepancy — one that cannot be
  traced to the 2026-07-03 seeding gap. That would mean the swallowed increment
  has actually dropped something, and the right response then is a reconcile
  routine driven by `GET /posts?rootAuthor=<uid>`, which returns every reply
  whose thread root belongs to that user, each carrying `record.reply.root.uri`.
  One paginated scan per owner yields the true count for *all* their prompts at
  once — the same query the replies feed and search already run, so the
  reconciler is a grouping over an existing call, not new upstream surface.

  *Correction to § No ORM, above.* That entry lists "denormalized counters
  (`user-badge-counters`, reply counts) that exist *only* because Firestore can't
  join and should be deleted outright." That is right about `user_badge_counters`
  and **wrong about `reply_count`**: its source of truth is not in our database at
  all, it is in Antiphony, behind HTTP, with no count to ask for. No amount of
  Postgres makes that a join. Reply counts do not get deleted by the migration.

- **No ORM — the ports ARE the portability seam (2026-08-09, engineering).**
  Asked whether an ORM would make a future database move less painful. Verdict:
  **no**, and not for the usual anti-ORM reasons.

  *Why an ORM can't do the job here.* There is no ORM for Firestore — Prisma,
  Drizzle, TypeORM and Kysely all model relational tables. Adopting one is not
  buying insurance against a future migration; it **is** the migration to
  Postgres, executed now, paid in full, to hedge a move nobody has chosen. The
  portability ORMs do offer is also weaker than advertised even within SQL: real
  apps leak through them via index strategy, JSON columns, RLS, full-text search,
  and migration semantics.

  *What the seam actually is.* `apps/vox-pop-api/src/adapters/outbound/firebase/`
  (25 non-test modules) plus 8 infra modules under `src/lib/`; `functions/`
  funnels through `functions/src/admin.ts`. Six of those adapters already sit
  behind explicit interfaces in `packages/hosted/ports`, whose own doc comments
  state the intent ("an alternative store can implement it without touching the
  service or routes"). That is a *better* abstraction than an ORM because it is
  shaped by the domain (`findUidByPhoneNumber`) rather than by rows and joins —
  an ORM would sit underneath these ports, not replace them.

  *Why the real cost is untouched by an ORM.* A Firestore → Postgres port would
  spend its budget on the **data model**, not query syntax: 3 collection-group
  query sites that collapse into `WHERE` clauses; denormalized counters
  (`user-badge-counters`, reply counts) that exist *only* because Firestore can't
  join and should be deleted outright; the `enrichments/<resource>/items/{id}`
  layout that wants to be a table with a foreign key; transactions; security
  rules as an authz layer; and an emulator-based test strategy. An ORM addresses
  none of it. Corollary worth keeping: because the move would *simplify* the
  model, the port is more tractable than it feels — days of adapter rewrites, not
  a quarter.

  **Trigger to revisit:** only a decision to actually move to Postgres (Firebase
  Data Connect is the low-friction door, being Postgres under a Firebase-shaped
  API). At that point adopt Drizzle **as part of** the migration, behind the
  existing ports — never speculatively, to "keep the option open."

  *Done instead, same day:* hardened the seam rather than abstracting it —
  renamed `FirestoreTimestampSchema` → `TimestampSchema` (59 sites, 14 files;
  the behaviour was always store-neutral, only the name dragged the vendor into
  `apps/mobile`, `packages/bff-client`, and dashboard components that have no
  Firestore dependency), and removed the direct `firebase-admin` imports from two
  `apps/web` routes. The residue is **Drift #8**. One thing this audit did *not*
  find: `adapters/inbound/rest/replies.ts` mentions `FieldValue` only in a
  comment, and that comment documents the seam working correctly — the route
  passes `null`, the binding translates it. Don't re-flag it.

- **Reply deletion: DROPPED — archiving is the triage action (2026-08-05, product
  owner).** "We only want to allow for reply archiving for now." The tracked item
  is closed, not deferred: don't re-open it as tech debt, and don't add a Delete
  action to any reply surface. This settles a question the old entry left hanging
  in two halves, and **both halves are now closed the same way**:
  - *Soft delete (app tier)* — widening the status enum past
    `'live' | 'archived'` — is **not** wanted. It was always behaviourally
    identical to Archive, i.e. a second name for a shipped feature.
  - *Real deletion (platform tier)* — destroying the Antiphony post — is **not**
    scheduled. If "purge this recording from my account" is ever asked for (spam
    or abusive voicemail is the plausible trigger), it starts as a lexicon/API
    change in `bbthorson/antiphony`, not here.

  State of the code, which already matches: `apps/web` has no delete action (the
  one that shipped always 400'd and was removed 2026-07-25), and the client status
  union is `'live' | 'archived'` end to end. Two loose threads left deliberately
  untouched — `ReplyRecord.status` in `packages/shared/types/records.ts` still
  *admits* `'deleted'` (nothing writes it), and the unreferenced
  `BulkActionBar.tsx` still carries a dead `onDelete` prop, tracked as dead code
  in the UX audit. Full narrative in the archive.

- **Video: app-tier, permanently — Antiphony is waveform-only (2026-07-21, product
  owner).** Antiphony will **never** produce video; it only ever computes the
  waveform, and turning that waveform into a visualization is an app-tier concern.
  There is no video-vs-platform split question. **The decision stands; the
  implementation does not.** This entry originally recorded that the app-tier
  implementation (`functions/src/services/videoService.ts` +
  `callable/generateVideo.ts`, wired from `apps/web` `use-video-generation.ts`)
  "already matches this and stays" — every one of those files has since been
  deleted, the browser half on 2026-08-08 and the server half on 2026-08-14,
  because the callable had been inert since the Antiphony migration. What
  survives is the *ruling*: if video comes back, it comes back app-tier, and it
  renders from `embed.waveform` rather than re-analyzing raw audio with FFmpeg
  `showwaves` — which was filed here as an optional follow-on and is now simply
  how a rebuild should start.
  This was the **last open product decision** in the registry; the product-gated tier
  is now empty. See [§ #8b in the archive](archive/tech-debt-resolved-2026H1.md#8b--enhancement-rewiring-video--waveform--resolved-2026-07-21).

- **Prompts → Bluesky publishing: DROPPED (2026-07-21, product owner).** Posting
  prompts to a PDS shipped as the Phase 4c MVP (PR #509) and was deleted in
  Stream 4 (route in F7 A2 pt.2; `profileRecordToLexicon` + `packages/core` in E2).
  It will **not** be rebuilt. Prompt distribution is a per-prompt **share button /
  URL** (the outbound-channel decision from the settings-simplification session —
  see `specs/channels.md` + the `settings-channels-simplification` memory), so a
  PDS *prompt* record adds nothing over sharing the canonical link. Confirmed no
  residual code (`grep publish-prompt` → nothing).
  **The share button this decision leans on now exists** as of 2026-07-26 —
  `SharePromptDialog` ([§ #4b in the archive](archive/tech-debt-resolved-2026H1.md#4b--new-prompt-creation-redesign--resolved-2026-07-26)): canonical link, embed snippet, share video, opened
  from every prompt surface and from the post-publish landing. Outbound
  distribution is done; nothing here is waiting on it.
  **No AT Protocol publishing of any kind is planned** — profile publishing (3c) was dropped the same day (the
  direction reversed to an optional profile *import*, see § Deferred Features), and
  reply publishing stays blocked on private-post support (the atproto **spaces**
  alpha does not change that — see § AT Protocol profile). Nothing writes to a PDS.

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
