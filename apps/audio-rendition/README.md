# `@vox-pop/audio-rendition`

Transcodes Antiphony webm/opus blobs to mp3, cached by content address.

`GET /?src=<encoded Antiphony blob URL>[&filename=<name>]` → `audio/mpeg`.

## Why this one stays on Google Cloud

It shells out to `ffmpeg`, and no Workers runtime can spawn a subprocess. That
is the single requirement Cloudflare's serverless runtime cannot satisfy at any
amount of effort, so `specs/future/cloudflare-migration.md` § 9 chose "keep one
small Cloud Run service" over Cloudflare Containers (a new runtime and deploy
system for a job that has run **once**) and ffmpeg.wasm (a research task whose
failure mode is static played to a live caller).

**Keeping a Cloud Run service is not the same as keeping `functions/`.** The
Firebase-specific wrapper — `onRequest`, `firebase-functions/logger`,
`admin.storage()` — is what got deleted. The handler, the SSRF allowlist, and
the cache logic ported unchanged.

## The two things that were invisible before the port

Both are documented in migration spec § 9; both would have shipped a service
that builds green and fails on first use.

1. **`ffmpeg` was never a declared dependency.** `src/rendition.ts` spawns a
   bare `ffmpeg` off PATH. As a Firebase Function that resolved only because
   Google's Node runtime image ships the binary. `node:22-slim` does not, so
   `Dockerfile.audio-rendition` installs it and **asserts it at build time**;
   `src/index.ts` probes again at startup.
2. **The cache was written through `firebase-admin`.** It now goes through the
   `RenditionCache` port (`src/lib/rendition-cache.ts`) with a
   `@google-cloud/storage` binding — one line to swap for R2 (§ 8.2), at which
   point this service has no Google SDK in it at all.

## Status: deployed, and the only transcoder in production

> Verified 2026-08-17 against the deployed services.

`vox-pop-audio-rendition` runs in us-east4 and **both live audio paths depend on
it.** `functions/` has not existed since 2026-08-15, so there is no standby
behind this service:

| Consumer | Var | Serves | Failure mode if this service dies |
|---|---|---|---|
| ~~`vox-pop-api`~~ | `AUDIO_RENDITION_FUNCTION_URL` | ~~creator reply downloads~~ — **cut over to Antiphony 2026-08-18** | nothing; it no longer asks this service |
| `vox-pop-telephony` | `TELEPHONY_AUDIO_FUNCTION_URL` | live Twilio `<Play>` — **the only remaining consumer** | greeting degrades to TTS reading the prompt title |

The env var is still *set* on `vox-pop-api`, deliberately: it is the fallback if the
Antiphony rendition route regresses. It is simply not consulted while
`ANTIPHONY_RENDITIONS=true`.

Do not delete it. Retirement is step 4f — [runbook below](#retirement-step-4f).

## 🔴 It is deployed but no longer *serving* — found 2026-08-17

**Every request this service receives from either consumer currently fails with
`400 Invalid src`.** It has been this way since Antiphony's contract `0.5.0`
deploy (2026-08-16T21:15), and it is silent in both directions.

The cause is an allowlist that outlived its input. `parseSourceUrl` accepts only
`storage.googleapis.com` with a `/<bucket>/blobs/<collection>/<cid>` path shape
(`ALLOWED_SOURCE_HOSTS`, and see the note at the end of this file — the asymmetry
was a *known* Phase E coupling, just not one anyone expected to bite this early).
Since `0.5.0`, `AudioEmbedView.url` is Antiphony's **audio proxy** —
`https://api.antiphony.dev/api/v1/audio?url=blobs/…` — so the `src` both callers
pass is now a host this service refuses, with the blob in a query parameter rather
than a path.

Reproduced against the deployed revision (`e384ea3`):

```bash
URL=$(gcloud run services describe vox-pop-audio-rendition \
  --project vox-pop-simple --region us-east4 --format='value(status.url)')
PROXY='https://api.antiphony.dev/api/v1/audio?url=blobs%2Fvoxpop%2F<cid>'
ENC=$(python3 -c 'import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1],safe=""))' "$PROXY")

curl -s -o /dev/null -w '%{http_code}\n' "$URL/?src=$ENC&filename=test.mp3"     # 400
curl -s -I -o /dev/null -w '%{http_code}\n' "$URL/?src=$ENC&filename=test.mp3"  # 400 ← what isRenditionReady probes with
```

Both consumers **fail safe**, so once they reach this service at all the result
degrades rather than errors:

| Consumer | Will degrade to |
|---|---|
| `vox-pop-api` download | `format: 'original'` on every reply — a webm/opus file named after its CID. Exactly the outcome step 4e exists to prevent, arrived at by a different route. |
| `vox-pop-telephony` | `resolvePromptAudio` returns null, so the greeting degrades to Twilio TTS speaking the prompt **title** instead of the creator's recorded voice. No static. |

> ✅ **Confirmed live 2026-08-17.** Briefly masked by a worse upstream break
> (`ANTIPHONY_PUBLIC_BASE_URL` unset on `antiphony-core-api`, which suppressed
> every post's `embed` and made downloads `404` before a rendition URL was ever
> built). That is fixed; this is now the live defect, and every claim above is
> observed rather than inferred:
>
> - production embeds are proxy-shaped, **8/8** replies, 0 signed-GCS
> - `vox-pop-api` logs, on a real download:
>   `[rendition] probe failed; download falls back to the raw blob  status: 400`
> - `GET /replies/{id}/download` → `200`, `format: 'original'`, with the filename
>   composed correctly and then discarded (on `original` the client gets the
>   upstream URL, and `download` on an anchor is ignored cross-origin)
>
> Tracked as **Drift #9**, with the resolved root cause as **#10**, in
> [`docs/tech-debt.md`](../../docs/tech-debt.md#architecture-drift-code--theory).
>
> ✅ **Update 2026-08-18 — the downloads half is fixed.** `ANTIPHONY_RENDITIONS=true`
> is set on `vox-pop-api`, so the BFF asks Antiphony rather than this service, and
> `GET /replies/{id}/download` now returns `format: 'mp3'` with a real mp3 under the
> composed filename. Verified in production; see Drift #9.
>
> **This service is therefore no longer in the download path at all** — only the
> telephony one, where the flag is not yet flipped. Everything below still applies
> to that half.

**This made the flip a bug fix rather than a provider swap** — there was no working
mp3 path to preserve, so "soak the old provider first" was moot, and the rollback
(`--remove-env-vars`) returns to *this* broken state rather than a good one: a
floor, not a safe harbour. That reasoning applied to downloads, which are now done.
It applies unchanged to telephony, which is not.

Patching `ALLOWED_SOURCE_HOSTS` is **not** the fix. This service fetches `src`
directly and needs the blob's path shape; teaching it to unwrap a proxy URL is real
work on a component being deleted. The fix already exists and is merged — it just
needs gate 1.

## Cutover from `functions/` — ✅ complete 2026-08-15

Kept for the ordering argument, which the 4f runbook reuses. `telephonyAudio` was
a **live URL Twilio held**, not a deprecated alias — the endpoint's deployed name
is its contract, so it moved by *adding* an origin and repointing env vars, never
by renaming in place. This repo has been bitten by getting that order wrong (the
`onOrgMembershipChanged` cleanup, migration spec § 9).

1. ✅ **Deployed**, `/health` confirmed against the expected commit. The deploy
   workflow asserts that plus the SSRF allowlist, but *not* a real transcode —
   see [the manual check](#the-manual-transcode-check), which is still the only
   thing that proves ffmpeg works.
2. ✅ **Creator-download path exercised.** The `filename` support added in #811
   had never run in production — the `audioRendition` function was registered but
   never served, so both env vars pointed at `telephonyaudio`. There was no "it
   worked before" to fall back on.
3. ✅ **Both env vars repointed** — `AUDIO_RENDITION_FUNCTION_URL` on
   `vox-pop-api`; `TELEPHONY_AUDIO_FUNCTION_URL` on `vox-pop-telephony` (Cloud
   Run) **and** in `apps/telephony/wrangler.jsonc` (the Worker), two places and
   easily missed. `--update-env-vars`, never `--set-env-vars`.
4. ✅ **Soaked**, then `functions/`, `deploy-functions.yml`, `functions/scripts/`,
   and the `functions` stanza in `firebase.json` deleted — plus the deployed
   `telephonyAudio` function itself.

Step 4 was deliberately not part of the change that introduced this service: the
old function kept serving until the new one was proven, which is what made it
reversible.

## Retirement (step 4f)

**Antiphony takes this service's job.** It adopted the same transcode code and
serves renditions from `GET /api/v1/audio?format=mp3`, so this app becomes
redundant — and deleting it is what removes the last reason this repo needs
Google Cloud at all (migration spec § 13).

Both consumers already have the code to switch, merged and dark:

| Consumer | Flag | PR | Set? |
|---|---|---|---|
| `vox-pop-api` | `ANTIPHONY_RENDITIONS=true` | #898 | **no** |
| `vox-pop-telephony` | `ANTIPHONY_RENDITIONS=true` | #896 | **no** |

The flag is read **per-deployable**, so these are two independent switches that
happen to share a name. That is deliberate: one changes a button, the other
changes a live call path.

### ✅ Gate 1 — CLEARED 2026-08-18: Antiphony transcodes on demand

**This is the blocker, and it fails silently rather than loudly.** Verified
2026-08-17 *by behaviour*, which is the only check worth trusting here:

```bash
curl -s https://api.antiphony.dev/health
# {"ok":true,"sha":"4f07b24…","backend":"firebase"}   ← pre-cutover revision

# The real test — a format-aware route 400s an unknown format. A route that
# ignores the parameter falls through to its normal 404.
curl -s -o /dev/null -w '%{http_code}\n' \
  'https://api.antiphony.dev/api/v1/audio?url=blobs/voxpop/nope&format=notareal'
# 404  → format is IGNORED. 400 → format is supported; gate 1 is clear.
```

While it returns 404, `?format=mp3` serves **the canonical webm/opus**. So
flipping a flag today is not a no-op:

- **telephony** → Twilio plays roughly a minute of static *while reporting
  success*, invisible from the Twilio debugger. Exactly what `isTwilioPlayable`
  exists to prevent.
- **the BFF** → worse in one respect. `isRenditionReady`'s HEAD probe passes
  because the **blob** exists, so the download route mints a token and
  `/api/v1/media/{token}` serves webm bytes labelled `audio/mpeg` under an `.mp3`
  name — silent corruption instead of the honest `original` fallback.

Clearing gate 1 needs, in Antiphony's repo:

0. **Any working deploy path for `antiphony-core-api` at all.** Checked
   2026-08-17: there isn't one. `deploy.yml` used to be a smoke-gated Cloud Run
   pipeline (`build · deploy · smoke · promote`), and it was rewritten to a
   **wrangler/Workers** deploy between 21:14 and 22:04 on 2026-08-16 — the current
   file has zero `gcloud run` references. So the old path is deleted and the new
   one has never authenticated. **Last successful deploy of any kind: 2026-08-16
   21:14.** That, not merely a missing secret, is why `api.antiphony.dev` is frozen
   at `4f07b24`.
1. `CLOUDFLARE_API_TOKEN` present in repo secrets — it is empty, which is why
   `wrangler deploy` refuses non-interactively and `deploy.yml`'s runs failed
   2026-08-16T22:04 and 2026-08-17T15:43. Note this unblocks the **Workers**
   cutover; it does not restore a Cloud Run deploy, so the `format` support that
   gate 1 wants arrives *via* the Workers migration rather than independently of
   it.
2. `deploy.yml` re-run (it has `workflow_dispatch`) and `/health` reporting the
   step-4 sha with the `format` behaviour above.
3. Its **transcode service** deployed. The core-api ↔ rendition-service wire has
   never carried a byte over a real network, so first use is first proof.

### ✅ Gate 2 — CLEARED 2026-08-19: the limit is keyed on the object, not the IP

Antiphony's audio route *used to* carry `RATE_LIMITS.read` (60/min, **IP-keyed**),
which its own migration spec recorded as blocking the telephony cutover: Twilio
fetches from a small pool of addresses, so every concurrent call shared a handful
of buckets. Since step 4c that limit also governs an on-demand **ffmpeg run**, not
just a storage read.

Antiphony fixed it at the source. The route now runs two limits, and the pairing
is the point:

- `RATE_LIMITS.read` (60/min) keyed by `audioBucketKey` → `(objectPath, format)`.
  Two calls playing two *different* prompts no longer share a bucket; what is
  bounded is repeated demand for the same rendition, which on a miss is a
  repeated transcode. That is what the limit was always for.
- `RATE_LIMITS.readAggregate` (1200/min, IP-keyed) above it, because an
  object-derived key has unbounded cardinality and therefore no aggregate bound
  of its own. Deliberately loose; Twilio's pool will not approach it.

Unkeyable input (junk, traversal, an unknown format) returns `null` and falls
back to the IP bucket, so varying one character cannot mint a fresh limit.

Verified present in the **deployed** sha (`b119795`), not just on Antiphony's
master — the distinction that matters, per Drift #10's trap.

### The flips, in order

**`vox-pop-api` first.** Its failure mode is a bad download a creator can retry;
telephony's is dead air on a live call. Vars live on the Cloud Run service, not in
the deploy workflows, so neither flip needs a deploy — and each undo is one
command.

1. **Downloads** (needs gate 1):
   ```bash
   gcloud run services update vox-pop-api --region us-east4 \
     --update-env-vars ANTIPHONY_RENDITIONS=true
   ```
   Verify: download a real reply from the dashboard. It must land as
   `show-prompt-replier.mp3` **and be a real mp3** — `file ~/Downloads/<name>.mp3`
   should say `MPEG ADTS, layer III`, not `WebM`. A correctly-named webm is the
   gate-1 failure, and the filename alone will not reveal it.

   Rollback: `--remove-env-vars ANTIPHONY_RENDITIONS`

2. **Telephony** (needs gates 1 **and** 2) — ⚠️ **not a `gcloud` command.**
   **DONE in the repo 2026-08-19** — `"ANTIPHONY_RENDITIONS": "true"` is committed
   in `apps/telephony/wrangler.jsonc`. It is live once CI's Worker deploy lands
   and `/health` reports that commit; until then the running Worker is still on
   the old path. Verify as below — the flip is not proven by the commit.

   Twilio's voice webhook points at the **Worker**
   (`telephony.voxpop.audio/webhooks/sip`), so the Cloud Run
   `vox-pop-telephony` service serves no live calls. Flipping the flag there
   reports success and changes nothing a caller hears. The flip is a committed var
   plus a Worker deploy:

   ```jsonc
   // apps/telephony/wrangler.jsonc → "vars"
   "ANTIPHONY_RENDITIONS": "true"
   ```

   ```bash
   npx wrangler deploy -c apps/telephony/wrangler.jsonc
   ```

   Verify by placing a real call and listening to the prompt playback. Cross-check
   against this service's logs — a `HEAD → 400 [audioRendition] rejected source`
   means the Worker is still asking the old provider, so the deploy did not take:

   ```bash
   gcloud logging read 'resource.labels.service_name="vox-pop-audio-rendition"' \
     --project vox-pop-simple --freshness=15m --limit=20
   ```

   Static or silence means roll back. **Rollback is a second commit and deploy, not
   one command** — remove the var and `wrangler deploy` again. Budget for that
   before flipping a live call path; it is the one asymmetry between the two flips,
   and it is on the riskier one.

   > **Confirm the running Worker is the commit you think it is.** CI deploys it as
   > of 2026-08-17 (`deploy-telephony-worker.yml`) and asserts `/health` reports the
   > triggering sha, so this is now a `curl` rather than an act of faith:
   >
   >     curl -s https://vox-pop-telephony.bbthorson.workers.dev/health
   >
   > Before that it was hand-deployed and reported `sha: "dev"`, meaning a test call
   > proved nothing about which code ran. If you ever see `dev` again, someone
   > deployed bare — treat any call result as uninterpretable until it is redeployed.

Only the exact string `true` counts on either side — `1`, `yes`, and `TRUE` all
read as "not set", because a half-set flag must not half-cut-over.

### The legacy-source question, and why it dissolves

Both callers fall **through** to this service rather than failing when Antiphony
cannot serve a rendition — see `buildRenditionDownloadUrl` (BFF) and
`buildRenditionUrl` (telephony). Both refuse any `embed.url` that is not an
Antiphony audio-proxy URL, which reads like it protects a population of **older
records carrying signed GCS URLs**, and therefore like deleting this service would
permanently degrade those to `original`.

**It does not, and that is worth checking rather than assuming in either
direction.** `embed.url` is not stored per record — Antiphony *composes* it at read
time from the blob's CID and `ANTIPHONY_PUBLIC_BASE_URL`
(`apps/core-api/src/lib/audio-url.ts`, `audioPlaybackUrl`). So the shape a post
hydrates with is a property of the **deployed Antiphony**, not of when the post was
written. Confirmed present at the currently-deployed `4f07b24`:

```bash
# The route accepts bare object paths, which only 0.5.0+ does.
curl -s -o /dev/null -w '%{http_code}\n' \
  'https://api.antiphony.dev/api/v1/audio?url=blobs/voxpop/nope'   # 404, not 400/403
```

So there is no legacy population to migrate. The two ways the fallthrough can
actually fire are both transitional or self-resolving:

- **A deployed Antiphony older than `0.5.0`**, which would emit signed URLs. Not
  the case today, and gate 1 moves *forward* from here, never back.
- **`ANTIPHONY_PUBLIC_BASE_URL` unset**, where `audioPlaybackUrl` returns null and
  the post hydrates with **no `embed` at all** — so the download route 404s on
  "this reply has no audio" long before any rendition logic runs. Not a
  fallthrough case.

Which means the fallthrough is **defensive, not load-bearing**, and its dead-code
status is a reason deletion is clean rather than a blocker. Keep it until this
service is gone; it costs nothing and it is the honest thing to do while two
providers exist.

> Still worth one empirical look before step 4, because the cost of being wrong is
> a silently worse download: with the flag on, confirm a real reply resolves
> `format: 'mp3'` and that this service's request logs stay empty (step 3 below).
> An unexpected hit here means a source shape nobody predicted — investigate it
> rather than deleting through it.

### Then, and only then

1. Soak both flags — at minimum one real call and one real download after each.
2. Remove `AUDIO_RENDITION_FUNCTION_URL` from `vox-pop-api` and
   `TELEPHONY_AUDIO_FUNCTION_URL` from `vox-pop-telephony` **and**
   `apps/telephony/wrangler.jsonc`. Two places for the telephony one, same trap
   as the inbound cutover.
3. Confirm the service is receiving nothing:
   ```bash
   gcloud run services describe vox-pop-audio-rendition --region us-east4 \
     --project vox-pop-simple --format='value(status.traffic)'
   gcloud logging read \
     'resource.labels.service_name="vox-pop-audio-rendition"' \
     --project vox-pop-simple --freshness=7d --limit=5
   ```
   Zero request logs over a week that included real calls and downloads is the
   evidence. **Do not skip to step 4 on the strength of the env vars alone** —
   that is the mistake this file's own history is a monument to.
4. Delete `gcloud run services delete vox-pop-audio-rendition --region us-east4`,
   then `apps/audio-rendition/`, `.github/workflows/deploy-audio-rendition.yml`,
   `Dockerfile.audio-rendition`, and the workspace entry in the root
   `package.json`.
5. Update migration spec § 13 (`deploy-audio-rendition.yml` is the row that keeps
   Actions from reaching zero) and § 9's decision, which is what this app was.

Rollback after step 4 is a redeploy from git history plus repointing the env
vars — recoverable, but no longer one command. Steps 1–3 are where the safety is.

## The manual transcode check

Referenced by both runbooks above: it is the only thing that proves ffmpeg
actually works, and the deploy workflow cannot do it — it needs a real Antiphony
blob URL, which is not available to CI.

```bash
URL=$(gcloud run services describe vox-pop-audio-rendition \
  --project vox-pop-simple --region us-east4 --format='value(status.url)')

# A signed blob URL, e.g. from the BFF's reply payload. Must be a fresh one —
# the GCS signature has a short TTL and an expired one 403s at fetch, which
# surfaces here as a 400 (InvalidSourceError), not a transcode failure.
SRC='https://storage.googleapis.com/antiphony-core.firebasestorage.app/blobs/voxpop/<cid>?X-Goog-Signature=...'

# Inline — the telephony shape. Expect 200 audio/mpeg and a real mp3.
curl -sS -D- -o /tmp/rendition.mp3 "$URL/?src=$(python3 -c 'import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1],safe=""))' "$SRC")"
file /tmp/rendition.mp3   # → "Audio file with ID3" / "MPEG ADTS, layer III"

# Attachment — the creator-download shape, never exercised in production.
curl -sSI "$URL/?src=...&filename=my%20show.mp3" | grep -i content-disposition
```

A 502 here with a 200 on `/health` is the ffmpeg-missing signature. Check the
startup logs for `NO FFMPEG ON PATH`.

## Local development

```bash
npm run dev -w @vox-pop/audio-rendition    # tsx watch, binds :8080
npm run test -w @vox-pop/audio-rendition
```

`npm run dev` needs a local `ffmpeg` (`brew install ffmpeg` / `apt install
ffmpeg`) and application-default credentials for the cache bucket. Note this is
the one environment where a *missing* local ffmpeg is easy to miss in the
opposite direction: the container has it, your machine might not, and the
startup probe tells you which.

## Configuration

| Var | Default | Notes |
|---|---|---|
| `PORT` | `8080` | Injected by Cloud Run |
| `RENDITION_BUCKET` | `vox-pop-simple.firebasestorage.app` | Cache bucket. Explicit here; the Firebase version resolved it implicitly as the project default |
| `ANTIPHONY_BLOB_BUCKET` | `antiphony-core.firebasestorage.app` | The one bucket whose objects may be transcoded. **A security control** — see `parseSourceUrl` |
| `LOG_LEVEL` | `info` in prod | |
| `COMMIT_SHA` / `BUILD_TIME` | `dev` / null | Stamped by the deploy workflow; reported by `/health` |

Note the two buckets are in **different projects** — sources in `antiphony-core`,
the cache in `vox-pop-simple`. Migration spec § 8.2 depends on that distinction.

The source-host allowlist is **hardcoded** (`storage.googleapis.com`) while the
bucket is env-overridable. That asymmetry is a known Phase E coupling: when
Antiphony's blobs move to R2, this needs a code change, not a config change.
