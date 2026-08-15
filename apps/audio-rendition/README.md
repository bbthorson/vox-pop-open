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

## Cutover — the ordering matters

`telephonyAudio` is a **live URL Twilio holds**, not a deprecated alias. The
endpoint's deployed name is its contract, so this moves by *adding* an origin and
repointing env vars, never by renaming in place.

This repo has been bitten by getting this order wrong (the `onOrgMembershipChanged`
cleanup, migration spec § 9). Do it in this order:

1. **Deploy this service** and confirm `/health` reports the commit you expect.
   The deploy workflow asserts that plus the SSRF allowlist, but *not* a real
   transcode — see the manual check below, which you must run.
2. **Exercise the creator-download path explicitly.** The `filename` support
   added in #811 has **never run in production** — the `audioRendition` function
   was registered but never served, so both env vars pointed at `telephonyaudio`.
   There is no "it worked before" to fall back on here.
3. **Repoint both env vars** at the new service URL:
   - `AUDIO_RENDITION_FUNCTION_URL` on `vox-pop-api`
   - `TELEPHONY_AUDIO_FUNCTION_URL` on `vox-pop-telephony` (Cloud Run) **and** in
     `apps/telephony/wrangler.jsonc` (the Worker) — two places, easily missed
   Use `--update-env-vars`, never `--set-env-vars`.
4. **Soak.** Place a real call and download a real reply.
5. **Only then** delete `functions/`, `deploy-functions.yml`, `functions/scripts/`,
   and the `functions` stanza in `firebase.json`.

Step 5 is deliberately not part of the change that introduced this service. The
old function keeps serving until the new service is proven, which is what makes
this reversible: rolling back is repointing the env vars back.

### The manual transcode check

The deploy workflow cannot do this — it needs a signed Antiphony blob URL, which
is short-lived and not available to CI.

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
