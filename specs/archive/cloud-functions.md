---
status: archived
archived: 2026-08-15
last_validated: 2026-08-14
---

# Spec: Cloud Functions Architecture (ARCHIVED)

> **`functions/` no longer exists.** It was deleted on 2026-08-15 — Phase A step 3
> of [`specs/future/cloudflare-migration.md`](../future/cloudflare-migration.md) —
> along with `.github/workflows/deploy-functions.yml` and the `functions` stanza in
> `firebase.json`. **Nothing below describes the tree as it is today.**
>
> Where its contents went:
>
> | Was | Now |
> |---|---|
> | `http/audioRendition.ts` (`audioRendition` + `telephonyAudio`) | [`apps/audio-rendition`](../../apps/audio-rendition) — Hono on Cloud Run, us-east4 |
> | `triggers/organizations.ts` (`onOrgMembershipChanged`) | Inline in the BFF: `adapters/outbound/firebase/org-membership-sync.ts` |
> | `triggers/replies.ts` (AI enrichment) | The BFF's pull-first pipeline: `lib/reply-enrichment.ts`, `lib/reply-scorer.ts` |
> | `callable/generateSocialVideo.ts` | Deleted 2026-08-14, not moved |
> | `scripts/` | Deleted with the directory |
>
> Kept for the deployment history and for § 0's gen2-functions-are-Cloud-Run-services
> note, which explains why the cleanup needed `gcloud functions delete` rather than
> `gcloud run services delete` — the mistake that produced two orphaned function
> records. That story is told in full in the migration spec's § 9.

## Overview
`functions/` held **one** exported endpoint: the audio-rendition HTTP endpoint
(deployed under two names). Everything else that used to live here has moved or
died.

> **Architectural Note:** AI enrichment (transcription, sentiment analysis, energy scoring, summarization) and voice isolation originally ran as Firestore triggers in `functions/src/triggers/replies.ts`. That cluster was removed and migrated to a pull-first enrichment pipeline inside the Hono BFF gateway (`apps/vox-pop-api/src/lib/reply-enrichment.ts` & `reply-scorer.ts`). The `generateSocialVideo` callable followed on 2026-08-14, deleted rather than moved — see § 2.

> **Nothing left here needs this runtime.** The one export that did —
> `onOrgMembershipChanged`, Eventarc-backed, and there is no Firestore trigger
> without Firebase — moved into the BFF on 2026-08-14 (§ 3). What remains,
> `audioRendition`, does **not**: it is a plain HTTP endpoint with no trigger
> semantics, living here only because it needs ffmpeg, which it would need
> anywhere. That distinction was the whole content of the "can we leave Firebase
> Functions" question, and the answer is yes — the only open work is finding
> ffmpeg a home. See
> [`specs/future/cloudflare-migration.md`](future/cloudflare-migration.md) § 9.

## 0. These are gen2 functions, which means they are Cloud Run services

Every export uses `firebase-functions/v2` (`onDocumentWritten`, `onCall`,
`onRequest`). Gen2 functions deploy as Cloud Run services, so:

- their URLs are `*.run.app`, not `*.cloudfunctions.net`;
- they appear in `gcloud run services list` alongside `vox-pop-api` and
  `vox-pop-telephony`, distinguishable only by having been deployed by
  `service-…@gcf-admin-robot.iam.gserviceaccount.com`;
- **the service name is the export name, lowercased** — `telephonyAudio`
  becomes `telephonyaudio`.

`gcloud run services list --project vox-pop-simple` is the authoritative view of
what is live, and carries a per-service deploy timestamp. `gcloud functions list`
has been observed returning empty while all three services were plainly running
(2026-08-14) — do not read it as evidence of anything.

There is no migration pending to "move functions to Cloud Run." That is already
the runtime. What was missing until 2026-08-14 was deploy *automation*, not a
different platform.

## 1. Directory Structure

- **`/http`**: Plain HTTP endpoints (`audioRendition.ts`).
- **`/services`**: Shared business logic and third-party drivers (audio rendition).

`/triggers` and `/callable` are both gone — see § 3 and § 2.

Note that **file names and export names differ**, and the export name is what
gets deployed: `http/audioRendition.ts` exports both `audioRendition` and
`telephonyAudio`.

## 2. Callable Functions (`/callable`) — none, as of 2026-08-14

`/callable` is gone. It held one export, `generateSocialVideo`, which rendered a
social video snippet from a reply's audio via FFmpeg.

It was deleted rather than migrated because it had already stopped working.
The handler resolved its subject by reading `prompts/{id}` and `replies/{id}`
directly, and both collections stopped being written when canonical posts moved
to Antiphony — so it could not resolve *either* entity type. Its only client,
`apps/web` `use-video-generation.ts`, was removed before that. Nothing had
called it successfully for some time, and no client SDK invokes it now.

Reviving it means resolving posts from Antiphony plus the enrichment namespace,
which is gated on the open "audio storage + signing ownership" question in
[`specs/archive/stream4-forward-plan.md`](archive/stream4-forward-plan.md).
Video stays **app-tier by decision** — Antiphony is waveform-only and will never
render video — so a rebuild draws from `embed.waveform` instead of re-analyzing
raw audio with FFmpeg `showwaves`. Catalog row: `enrichment.social-video`
(`status: removed`) in [`docs/features.yaml`](../docs/features.yaml), which also
records that the pricing page still advertises the capability.

**Ops note:** the deploy workflow runs without `--force`, so the pending
deletion of the `generatesocialvideo` Cloud Run service will fail the next
`deploy-functions` run until someone removes it by hand. That is the guardrail
working as designed — see § 5.

## 3. Firestore Triggers (`/triggers`) — none, as of 2026-08-14

`/triggers` is gone. Its last export was `onOrgMembershipChanged`, an
`onDocumentWritten` trigger on `organizations/{orgId}/members/{userId}` that
rebuilt the user's `orgMemberships` map and Firebase Auth custom claims from the
members subcollection.

It moved rather than died. The BFF performs every membership write, so it now
does the rebuild **inline and immediately** in
`apps/vox-pop-api/src/adapters/outbound/firebase/org-membership-sync.ts` instead
of eventually — Phase A step 2 of
[`specs/future/cloudflare-migration.md`](future/cloudflare-migration.md). The
path-over-body `orgId` derivation and the grandparent-collection check came
across intact; the role allow-list is now derived from
`UserRecordSchema.orgMemberships` rather than hand-listed, which drops `viewer`
(a role that schema never permitted).

**The behaviour change, accepted deliberately:** the trigger fired on writes from
any source, including a console edit. The inline call does not. Given the BFF is
the only writer, that is a correctness improvement — but a real difference.

**This is what makes `functions/` optional.** The one remaining export is a plain
HTTP endpoint; see § 1.

### Migration History: AI Enrichment Move to BFF
As recorded in [`docs/FEATURES.md`](../docs/FEATURES.md) and [`specs/audio-pipeline.md`](audio-pipeline.md):
- Delivery-based Firestore triggers for AI processing occasionally dropped work on transient failures or Firestore event drops.
- AI transcription, sentiment analysis, energy level detection, engagement scoring, key quote extraction, and tag generation were moved to the Hono BFF (`apps/vox-pop-api`).
- The BFF runs a pull-first sweep (`enrichment-sweep.ts`) using `gemini-3.1-flash-lite-preview` (configurable via `GEMINI_MODEL`).
- Enrichment gating is **built, ingest-side** (2026-08-13). `runReplyEnrichment` resolves the *prompt author* — the payer, not the replier — and skips scoring entirely when they are not `creator_pro`, so the LLM call never happens rather than happening and being hidden. Skipped replies land at `aiStatus: 'gated'`, a terminal state the sweep does not re-claim. Studio denoising (`audio.voice-isolation`) still has no implementation, and therefore no gate. See [`docs/features/enrichment-ai-metadata.md`](../docs/features/enrichment-ai-metadata.md) for why ingest-side won over read-side, and [`docs/features.yaml`](../docs/features.yaml) for status.

## 4. HTTP Endpoints (`/http`)

**`audioRendition`** — `GET ?src=<encoded Antiphony blob URL>[&filename=<name>]` → mp3.
Transcodes an Antiphony blob to mp3 and caches by content address at
`renditions/telephony/{cid}.mp3`, so a given clip costs one ffmpeg run ever.

It lives here rather than in the BFF because **the BFF must not transcode**:
Antiphony content-addresses audio, and re-encoding in place would change the CID
that the atproto blob ref, dedup, and idempotency all ride on. The BFF's job is
to *authorize* a rendition and hand back its URL
(`apps/vox-pop-api/src/lib/audio-rendition.ts`), not to move bytes.

Two callers, one cache:
- **Twilio `<Play>`**, via `apps/telephony` (`TELEPHONY_AUDIO_FUNCTION_URL`) — no
  `filename`, response stays inline.
- **The creator's browser**, via the BFF's `GET /api/v1/replies/{id}/download`
  (`AUDIO_RENDITION_FUNCTION_URL`) — sets `filename`, flipping the response to
  `Content-Disposition: attachment`.

Both env vars may point at either export name; they are the same handler.

**Why it is public, and why that is acceptable:** Twilio fetches `<Play>` URLs
anonymously, so this cannot require a bearer. It is constrained by a host +
bucket allowlist (`src` must be `storage.googleapis.com`, in
`ALLOWED_SOURCE_BUCKET`, under `blobs/`, ending in a content address), by the
fact that Antiphony blob URLs carry a short-TTL GCS signature so a caller can
only transcode bytes they could already fetch, and by `maxInstances`. The
`filename` param is allowlisted to `[A-Za-z0-9._-]` and RFC 5987-encoded in
`buildContentDisposition` rather than trusted.

### The `telephonyAudio` alias
The same endpoint is exported twice. `telephonyAudio` is the original name and a
**live deployed alias, not a deprecation stub** — a function's deployed name is
its URL, and Twilio holds that URL. Deleting the export deletes the service and
breaks every inbound call. Safe to remove only once both
`TELEPHONY_AUDIO_FUNCTION_URL` and `AUDIO_RENDITION_FUNCTION_URL` point at the
`audioRendition` name in every environment.

## 5. Deployment

`.github/workflows/deploy-functions.yml` deploys on pushes to `master` touching
`functions/**`, `packages/shared/**`, or `firebase.json`, and is
`workflow_dispatch`-able. By hand: `npm run deploy` from `functions/`.

- **`packages/shared` ships inside the bundle.** The `predeploy` hook in
  `firebase.json` builds it and copies `dist/` into `functions/bundled-shared`,
  which is why a shared-package change triggers a functions deploy.
- **Deploys are `--non-interactive` without `--force`, on purpose.** A deploy
  that would DELETE a function fails rather than proceeding, because an export
  name is a live URL (§ 4, the `telephonyAudio` alias).
  **One deletion is pending as of 2026-08-14:** `generateSocialVideo` is out of
  the tree (§ 2), so the next run of this workflow will fail on it until the
  service is removed by hand:
  `gcloud run services delete generatesocialvideo --project vox-pop-simple --region us-central1`.
  **Mind the region:** functions deploy to `us-central1` (the Firebase default),
  while `vox-pop-api` and `vox-pop-telephony` are in `us-east4`.
- **`_deployments/functions`** records the SHA of the last deploy, written by
  `functions/scripts/write-deploy-manifest.mjs`. It describes the last **full**
  deploy of the surface: a targeted `firebase deploy --only functions:<name>`
  skips the script entirely. Treat it as a lower bound and confirm against
  `gcloud run services list` when it matters.

> **Why this workflow exists.** Until 2026-08-14 `functions/` was the only
> deployable without CI. The result: the org trigger and the video callable ran
> 23 merged commits behind master since 2026-06-02; `telephonyaudio` was deployed
> by hand off a PR branch before that PR merged; and `audioRendition` — the
> renamed export from #811 — had never been deployed at all, so its `filename`
> support did nothing in production while every health signal stayed green. The
> BFF cannot detect this class of failure: it HEAD-probes the rendition endpoint
> and the stale handler answers 200. See `docs/tech-debt.md` § data export.

## 6. Shared Types & Standards
Cloud Functions share Zod schemas and record contracts from `@vox-pop/shared`.
*   Import from: `packages/shared/types/records.ts`
*   Ensures consistent validation and data contracts across clients, BFF, and background workers.
