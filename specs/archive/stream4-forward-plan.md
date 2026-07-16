# Stream 4 — Forward Plan (post-A3): nuke-and-reseed onto Antiphony posts

> **Status:** active · **Supersedes** the original Stream 4 "phases 1–5" (careful
> data migration) described in [`antiphony-roadmap.md`](./antiphony-roadmap.md)
> and the tail of [`vox-pop-bff.md`](./vox-pop-bff.md). Companion:
> [`antiphony-data-model.md`](./antiphony-data-model.md),
> [`vox-pop-bff.md`](./vox-pop-bff.md) (the BFF architecture + identity seam).

## What changed (why the old phases 1–5 are retired)

The original plan (dual-write `audio.post`, re-key enrichment, phased
read-repoint → write-repoint → delete legacy) existed to migrate data **without
loss** and **without breaking the running frontend**. Two facts from the product
owner remove both constraints:

1. **Single user today; data is nuke-able.** We can drop the existing Vox Pop
   Firestore content, keeping only a handful of prompts worth saving (one-time
   export). No forward data migration pipeline is needed.
2. **The front-ends are being reworked**, so we are **not** preserving the legacy
   fat `PromptView`/`ReplyView` API contract. Nothing needs to keep speaking the
   old shape during a transition.

Consequence: almost all remaining work becomes **greenfield + deletion**, not
migration. We do **not** relocate the legacy prompt/reply/user/feed/hydration
services to `@vox-pop/hosted`, and we do **not** build the dual-write / phased
cutover machinery. We build the new composition in the BFF, seed a few prompts,
and delete the legacy surface.

## Target architecture

```
Reworked front-ends ──► BFF (@vox-pop/api) ──HTTP──► api.antiphony.dev
   (web inbox, capture)     composes: posts + prompt/reply rules      (canonical audio.post;
                            + app-enrichment + identity                empty today — we seed it)
        │                          │
        │                          ├── owns Vox Pop app data (vox-pop-simple Firestore):
        │                          │   orgs, connectors, screening, notifications,
        │                          │   channels, app-enrichment (keyed by post URI), identity/atproto
        │                          └──HTTP──► apps/telephony, apps/relationships, 3rd-party enrichment
        │
        ├──► storage/CDN directly        (audio BYTES, via signed URLs the BFF returns — never proxied)
        │
apps/embed ──► api.antiphony.dev         (OPTIONAL: public, read-only, enrichment-free post reads)

apps/core-api / vox-pop-core-api backend ──► RETIRED (legacy surface dropped, not migrated)
```

**Decided topology (this plan ratifies the `vox-pop-bff.md` open decisions):**

- **App traffic goes through the BFF**, not FE-talks-to-both. Rationale: (1) the
  **prompt-vs-reply rules are Vox Pop app policy**, not Antiphony protocol — they
  belong in the BFF, not leaked into Antiphony or duplicated per client; (2) a
  prompt/reply **view is a post + enrichment** (transcript/sentiment/analytics/
  counts/viewer-state) — the BFF does the fan-out+merge server-side so the client
  gets one shape; (3) **one auth/PII surface** (the BFF holds the Antiphony
  relationship and injects the PII-free actor); (4) **write once for N clients**
  (web, embed, mobile). So the BFF **composes** (not pass-through) — this closes
  the `vox-pop-bff.md` "compose vs proxy" open decision in favor of compose.
- **Audio bytes go FE → storage/CDN directly** via signed URLs. "Don't proxy
  audio" is orthogonal to the API path — the metadata call still goes through the
  BFF; only the blob fetch is direct.
- **Public embeds MAY read Antiphony directly** (public, read-only, no
  enrichment). Narrow carve-out; the app surfaces do not.

## Data model: prompts & replies are Antiphony posts

VoxPop `prompts`/`replies` collapse into the Antiphony `dev.antiphony.audio.post`
model:

- **A prompt = a root post** (no parent StrongRef; creator-origin; "question"
  role).
- **A reply = a post with a parent StrongRef** to the prompt (audience-origin).
- The **rules that decide prompt-vs-reply** (root vs. threaded, origin, plus app
  policy like reply-gating / participant-only sub-threads — see the reply-gating
  data-model work) are **Vox Pop app policy, enforced in the BFF**, not encoded
  in the Antiphony protocol.
- **App enrichment** (transcript, sentiment, analytics, socialVideo, CRM notes,
  reply/unread counts, viewer state) lives in the **BFF / `@vox-pop/hosted`**,
  **keyed by the post `at://` URI**, and is merged into the composed view. It
  never enters `@antiphony/shared` or crosses to Antiphony.
- **PII never crosses to Antiphony** (unchanged from `vox-pop-bff.md` identity
  seam): a phone-only responder's post is stored under an opaque `authorId`; the
  number stays in Vox Pop enrichment.

## The BFF's Antiphony-facing surface is small

The entire job the BFF does against `api.antiphony.dev` is **2 writes + N
composed reads**:

### Writes (the whole write surface)

1. **create-prompt** — the single inbox page `…/prompts/new`. A **composite
   transaction** the BFF owns: (a) write the canonical **root post** to Antiphony;
   (b) create Vox Pop **app-side state** (prompt settings, screening defaults,
   channel/connector publishing, notifications); (c) **publish to Bluesky/atproto**
   (the existing `atproto/publish-prompt` orchestration). One FE call → BFF fans
   out. Must never be a direct-to-Antiphony write (it would bypass the rules and
   the app setup).
2. **create-reply** — the **capture** surfaces: `apps/public` prompt page,
   `apps/telephony` IVR, `apps/embed`. BFF writes the Antiphony **reply-post**
   (parent StrongRef to the prompt) and kicks off enrichment
   (transcription/sentiment). Telephony already funnels replies through a service
   (`/system/replies`) — it just repoints at the BFF (started in A5 part 1, the
   `service: 'voxpop'` selector).

### Reads

Composed by the BFF: fetch post(s) from Antiphony, merge app-enrichment by URI,
apply prompt/reply rules + viewer state, return one Vox Pop-shaped view. No
legacy `PromptView`/`ReplyView` preservation — these are new shapes for the
reworked FE.

### Audio

BFF returns signed URLs; the browser fetches bytes from the bucket/CDN directly.

## Revised phases (replace original 1–5)

Phase A (stand up the BFF) is **complete** except backend provisioning:
A1 scaffold ✓, A2 relocate app services ✓, A3 move route families ✓ (#687–#692),
A4 Antiphony HTTP client ✓ (bootstrapped #688), A5 part 1 ✓ (#693 — telephony
repoint + BFF `SYSTEM_AUTH_TOKEN`).

Forward phases (each independently shippable):

- **F0 — Deploy the BFF. ✅ DONE (Cloud Run, not App Hosting).** The BFF is a
  **Hono** service; Firebase App Hosting's build repeatedly misdetected it as
  Next.js (this monorepo hoists `next`) and, once bypassed, built with
  `NODE_ENV=production` and skipped devDependencies (esbuild). We moved it to
  **Cloud Run** via a root `Dockerfile` (`gcloud run deploy vox-pop-api --source .`,
  region `us-east4`, SA `firebase-app-hosting-compute@…` for Firestore + Secret
  access, `--allow-unauthenticated` since the BFF does its own auth). Live at
  **`https://vox-pop-api-606365996287.us-east4.run.app`** — verified `/health`, `/`,
  401 envelopes on authed routes, and the Antiphony client reaching
  api.antiphony.dev (502 "malformed response" because Antiphony is empty = F6).
  Env/secrets set on the service (`ANTIPHONY_API_BASE_URL`, `ALLOWED_ORIGINS`,
  `SYSTEM_AUTH_TOKEN`, `ADMIN_SERVICE_ACCOUNT_JSON`, `FIREBASE_PROJECT_ID`).
  telephony `VOXPOP_API_BASE_URL` repointed at the run.app URL. The abandoned
  App Hosting `vox-pop-api` backend + its config (`apphosting.api.yaml`, root
  `start` script) were removed. **Lesson: deploy non-Next Node services from this
  monorepo to Cloud Run, not App Hosting.**
- **F1 — BFF ↔ Antiphony auth. ✅ DONE.** Wired against the contract in
  `bbthorson/antiphony`'s `specs/service-auth.md` (PR #12): `antiphony-client.ts`
  now sends `Authorization: Bearer <ANTIPHONY_SERVICE_TOKEN>` (a static per-app
  service token, not the caller's forwarded Firebase bearer) plus
  `X-Antiphony-Acting-Actor: <uid>` on viewer-scoped calls; `originAppId` is
  derived by Antiphony from the matched token, never sent by the BFF. Fails
  closed (503) if `ANTIPHONY_SERVICE_TOKEN` is unset, mirroring
  `SYSTEM_AUTH_TOKEN`'s posture. **Not yet wired:** `X-Antiphony-Acting-Actor-Did`
  — needs A2 (identity linking) built in the BFF first. **Not yet done:**
  actually minting the `vox-pop` token pair in both deployments' secrets/env
  (Antiphony's `ANTIPHONY_APP_TOKENS`, this service's `ANTIPHONY_SERVICE_TOKEN`)
  — code is ready, deploy wiring is a separate step.
- **F2 — Read composition layer.** BFF endpoints that fetch Antiphony posts,
  merge app-enrichment by URI, apply prompt/reply rules + viewer state. Greenfield
  shapes for the reworked FE.
- **F3 — Write ops.** `create-prompt` (composite: Antiphony post + app state +
  atproto publish) and `create-reply` (capture → Antiphony reply-post + enrichment
  kickoff).
- **F4 — App-enrichment home.** Move the `ReplyEnrichmentRecord` cluster out of
  `@antiphony/shared` into `@vox-pop/hosted`, **re-keyed by post URI**; point the
  enrichment producers (functions) at it. (This is the one survivor of old
  phase 2, simplified — no dual-key bridge.)
- **F5 — FE rework** (separate track). Reworked front-ends consume the BFF (+ CDN
  for audio, + Antiphony direct for public embeds). Not gated on preserving any
  legacy contract.
- **F6 — One-time prompt ETL + nuke.** Small script: export the prompts (and any
  replies) worth keeping from vox-pop-simple Firestore → transform to `audio.post`
  records applying the prompt/reply rules → seed into antiphony-core. Nuke the
  rest of the legacy Vox Pop content.
- **F7 — Retire core-api.** Once the reworked FE no longer calls it: delete the
  **entire in-repo `apps/core-api` surface** (prompts/replies/users/**audio**/
  atproto/resolve/posts) and decommission the `vox-pop-core-api` App Hosting
  backend (already on the retired `bbthorson-vox-pop-core` mirror repo — see
  deploy topology below). Nothing "platform" needs to stay in *this* repo:
  Antiphony now lives in its **own** repo + project (`antiphony-core` /
  api.antiphony.dev), so `apps/core-api` here is entirely legacy scaffolding.
  **This supersedes `vox-pop-bff.md` § Route-ownership split**, which lists
  `audio`/`resolve`/`atproto` as "stays in apps/core-api (Antiphony platform)" —
  that assumed apps/core-api *was* Antiphony's in-repo source of truth, which the
  separate Antiphony deploy has since replaced. The audio **capability** is owned
  by the Antiphony platform going forward, with the BFF brokering signed URLs for
  direct-to-CDN byte fetches (see open decisions for where storage/signing lives).

## Deploy topology (as of 2026-07-02)

Project `vox-pop-simple`, region `us-east4`:

| Service | Platform | Source | Serves | URL |
|---|---|---|---|---|
| `vox-pop` | App Hosting | `bbthorson-vox-pop` / master (env `web`) | apps/web (inbox) | `inbox.voxpop.phonicfactory.com` |
| `vox-pop-prompts` | App Hosting | `bbthorson-vox-pop` / master (env `prompts`) | apps/public | `prompts.voxpop.phonicfactory.com` |
| `vox-pop-core-api` | App Hosting | **`bbthorson-vox-pop-core`** / **`main`** | core-api (legacy) | `api.voxpop.phonicfactory.com`, `api.phonicfactory.com` |
| **`vox-pop-api`** | **Cloud Run** | `bbthorson-vox-pop` / master, root `Dockerfile` | **the BFF** | `vox-pop-api-606365996287.us-east4.run.app` |

- **The BFF is on Cloud Run, not App Hosting** — App Hosting's Next-oriented
  monorepo build can't cleanly build a Hono service (Next misdetection +
  devDependency pruning). Cloud Run + a root Dockerfile mirrors the local build.
  Any future non-Next Node service from this repo should follow the same path.
- **App Hosting = one backend per app**; and `vox-pop-core-api` is wired to the
  **retired mirror repo** on `main`, so it can't be repurposed for the BFF while
  core-api must still run (until F7).
- **Antiphony** (`api.antiphony.dev`) lives in a **separate Firebase project**
  (`antiphony-core`, `antiphony--antiphony-core.us-east4.hosted.app`) — deployed,
  but **empty** today (F6 seeds it).

## What is explicitly dropped from the old plan

- Dual-write `AudioPostRecord` producers (old phase 1).
- Careful phased read-repoint-then-write-repoint (old phases 3–4).
- Relocating legacy `prompt`/`reply`/`user`/`feed`/`hydration` services to
  `@vox-pop/hosted` (unnecessary — the legacy surface is deleted, not preserved).
- Any legacy `PromptView`/`ReplyView` compatibility on the BFF.

## Open decisions

- [ ] **F1 Antiphony auth**: service token vs forwarded user bearer; how
      `originAppId` is asserted for multi-tenant attribution.
- [ ] **F6 ETL scope**: replies carried with saved prompts, or prompts only?
      Where the saved audio blobs live (keep in vox-pop-simple storage and
      reference by URL, or move to antiphony-core storage).
- [ ] **F4**: exact enrichment record shape once re-keyed by post URI (fold the
      legacy `replyId`-keyed fields verbatim, or reshape while greenfield).
- [ ] **F7 timing**: retire `apps/core-api` in-repo before or after the Stream 2
      Antiphony repo carve-out.
- [x] **Audio storage + signing ownership — DECIDED: Antiphony owns the blob.**
      Settled by Antiphony's own implementation (F7 D, 2026-07-14): its
      `POST /api/v1/audio/upload` hashes the bytes to a CID, stores them
      content-addressed at `blobs/{originAppId}/{cid}` in the **antiphony-core**
      bucket, and returns the atproto blob ref; its `GET /api/v1/audio?url=`
      302s to a signed URL (allowlist: `blobs/` only — it will NOT serve the
      legacy vox-pop-simple `audio/`, `prompts/`, `replies/` paths). The BFF
      persists no audio bytes; it brokers the upload hop and clients embed the
      ref verbatim. Consequences: F6's ETL must move any audio worth keeping
      into antiphony-core storage, and legacy audio URLs die with core-api.
