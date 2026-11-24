---
status: archive
archived: 2026-10-09
last_appended: 2026-10-24
---

# Tech Debt — Resolved Items (2026-08 to 2026-10)

Closed entries moved out of [`docs/tech-debt.md`](../tech-debt.md) on
**2026-10-09**, when that registry had drifted back to carrying more closed
sections than its header — "only open work" — allowed. Every section below is
moved verbatim except for relative links, which are re-pointed from this
directory, and one dated note on § Gemini → Cloudflare's model selector. The
earlier archive is [`tech-debt-resolved-2026H1.md`](tech-debt-resolved-2026H1.md).
**Nothing here is open**; where a closed row left a follow-up, the follow-up has
its own short entry in the live registry, named below.

The live registry is still the single source of truth for what's left.

## Item index

| Item | What it was | Closed | Follow-up left in the live registry |
|------|-------------|--------|-------------------------------------|
| **Drift #10** | `ANTIPHONY_PUBLIC_BASE_URL` unset — no audio reachable in production | 2026-08-17 | — |
| **Drift #9** | `apps/audio-rendition` rejected every request | 2026-08-20 (service deleted) | Telephony greeting never heard on a real call |
| **Drift #8** | Firestore access in `apps/web`'s three dev/test-only routes | 2026-08-15 | — |
| **Drift #7** | Firestore access in the BFF's inbound REST layer (pointer; full write-up in H1) | 2026-08-06 | — |
| — | Phone-OTP user provisioning implemented twice (pointer) | 2026-08-06 | — |
| — | Auth-SDK ownership (pointer) | 2026-08-06 | — |
| — | Next 15 → 16 | 2026-10-04 | — (follow-ups closed 2026-10-24, next row) |
| — | Next 16 follow-ups: Turbopack, `proxy.ts`, React Compiler lint | 2026-10-24 | — |
| — | Astro 5 → 7 (`apps/public`), plus the historical estimate | 2026-08-31 | — |
| — | Gemini → Cloudflare's model selector | 2026-10-07 (#1043) | — |
| — | Social share video | 2026-09-24 (rebuilt client-side) | — |
| — | The `analytics` rollup | 2026-10-04 | Production backfill of reply roots |
| — | Mobile telephony ports | 2026-10-04 | — |
| — | Orphaned `otp_sessions` collection | 2026-08-31 (database deleted) | — |
| — | Local dev identity vs. seed data | 2026-10-04 | — |
| — | Code and config that assert a retired architecture | 2026-09-13 | — |
| — | Drop the emptied `users.email_*` columns (`0020_drop_users_email_columns.sql` + `PiiField`) | 2026-11-23 | — |
| — | Mobile audio player vs. the Dot (`AudioDot.tsx` + `dot-geometry.ts`) | 2026-11-23 | Rotary scrub pad (`§ Dot playback dropped seek`) |

## Architecture Drift (Code ≠ Theory)

The banner below sat at the top of the live registry's § What's open until
2026-10-09, summarising both rows; it is kept verbatim.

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
[§ Closed 2026-08-06](tech-debt-resolved-2026H1.md#architecture-drift-7--firestore-access-in-the-bffs-inbound-rest-layer--closed-2026-08-06).
One follow-up outlived it — see directly below.

### Phone-OTP user provisioning implemented twice — ✅ closed 2026-08-06

Opened and closed the same day it was created by the Drift #7 cleanup.
`ensureUserForPhoneOtp` is deleted; `auth-otp.ts` calls `ensureUserForPhone`,
so telephony and the web OTP gate now provision phone identities through one
function. Write-up in
[§ Closed 2026-08-06](tech-debt-resolved-2026H1.md#phone-otp-user-provisioning-implemented-twice--closed-2026-08-06).

### Auth-SDK ownership — ✅ closed 2026-08-06

`user-auth.ts` is now the only module in `apps/vox-pop-api/src/adapters/` that
imports `getAdminAuth`, and the BFF's ESLint config enforces it. Recorded as an
optional tidy-up earlier the same day and done immediately after; write-up in
[§ Closed 2026-08-06](tech-debt-resolved-2026H1.md#auth-sdk-ownership-one-module-owns-the-firebase-auth-sdk--closed-2026-08-06).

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
[`docs/archive/security-audit-2026-08.md`](security-audit-2026-08.md). Two `npm audit`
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

### ~~Next 16 follow-ups (Turbopack, `proxy.ts`, React Compiler lint)~~ — ✅ **DONE 2026-10-24**

The three changes the upgrade above left behind, landed together with the
Next 16.4 security bump (16.4.1 fixed two critical unauthenticated RCEs and a
Server Actions DoS; the lockfile resolves 16.4.3).

- **Turbopack.** The jose WebCrypto pin moved from the `webpack()` hook to a
  Cloudflare-only `turbopack.resolveAlias`, and the hook is gone. Only
  `analyze` still passes `--webpack`, because `@next/bundle-analyzer` is a
  webpack plugin. Checked by listing the jose sources in `.next/server` after a
  Cloudflare build: with the alias, every jose import resolves to our
  `dist/webapi`; without it, 78 files from `@atproto/jwk-jose`'s nested jose@5
  `dist/node`. Lightning CSS also refused `globals.css`, whose `@import`s
  followed the `@tailwind` directives. css-loader had been hoisting them
  silently, and they now come first.
- **`middleware.ts` → `proxy.ts`.** The codemod's rename, file and function.
  A Next 16 proxy runs only on Node.js, and OpenNext logs that its Node
  middleware support is "experimental in cloudflare, and not officially
  maintained by OpenNext maintainers". It works under `wrangler dev`. **If the
  auth gate misbehaves on the Worker, check this first;** reverting the rename
  commit puts it back on the edge runtime.
- **React Compiler lint.** 17 findings, not the 14 counted at the upgrade,
  because three more arrived while the rules sat at `warn`. All fixed, and the
  five rules are back at `error`. Three keep an inline disable with a reason
  (state read from `window` after hydration, and an object URL made and
  revoked in an effect).

**The lesson worth keeping is OpenNext's, not Next's.** Next 16.4.3 under
`@opennextjs/cloudflare` 1.20.8 passed `build:cf` and every CI job, then
answered 500 on every rendered route in workerd (`Unexpected
loadManifest(/.next/server/preview-props.json) call!`). 1.20.13 fixed it. The
peer range did not warn: 1.20.8 declared `next: >=16.3.8`, which 16.4.3
satisfies, because OpenNext's peer range is a floor, not a compatibility
window (and `legacy-peer-deps=true` means npm never reads it anyway). CI builds
the Worker but never runs it, so **a Next bump is not verified until its
`build:cf` output has served a page under `wrangler dev`.** Raise
`@opennextjs/cloudflare` to its latest in the same change.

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

> **Resolved 2026-10-07 (#1043).** Shipped, in two steps: a Workers AI
> scorer (Gemma 4) went in beside Gemini first, then #1043 replaced both with
> Cloudflare's **Clef** decision model on Workers AI, called through the BFF's
> `AI` binding — `clefReplyScorer` in `apps/vox-pop-api/src/lib/reply-scorer.ts`,
> with the binding handed to module code by
> `apps/vox-pop-api/src/lib/workers-ai.ts`. The model is
> `@cf/cloudflare/clef-flash`, overridable to the 27B `clef` with `CLEF_MODEL`.
> Clef answers typed questions rather than writing text, so scoring produces
> **sentiment, energy and engagement only — no tags or summaries since
> 2026-10-07**; `aiSummary`/`aiLabels` stay on the record for older replies. The
> Gemini path, `GEMINI_*` config and `@google/genai` are gone, which also settles
> the naming point below, and the same PR added a "retrying" count to the admin
> pipeline so a scorer failing every call is visible. **Not done, and not
> carried as an open row:** the AI Gateway composability check and per-model
> cost/latency dimensions on `AdminPipelineCounts`. Reopen one if a second model
> or a cost bound becomes real. The rest of this section is the 2026-09-13
> decision record, unchanged.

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
[`docs/features.yaml`](../features.yaml).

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

## Open Design Questions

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
