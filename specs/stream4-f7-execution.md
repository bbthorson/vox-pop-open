# Stream 4 F7 execution plan — retire core-api

Concrete, file-level execution plan for **fully retiring `apps/core-api`** (the
`vox-pop-core-api` App Hosting backend). This supersedes the F7 sketch in
`stream4-forward-plan.md:171` with the real dependency surface discovered
2026-07-13.

## Why this is bigger than "delete apps/core-api"

core-api is **not** audio-only. It still backs live, non-audio dependencies with
no BFF replacement, so it can't be deleted until each is migrated:

| Consumer | What it still uses core-api for |
|---|---|
| apps/web atproto | OAuth **state/session KV store**, `bluesky-identity`, `atproto/signin`, `publish-prompt` profile+prompt reads, audio-URL resolution |
| apps/web **login** | `ensureSessionCookie` (`packages/web-api/session-management.ts`) → `/api/v1/system/auth/mint-session-cookie` on `CORE_API_BASE_URL`. **Every login**; hard failure if core-api dies. No BFF route exists. |
| apps/web + apps/public **rate limiting** | `packages/web-api/rate-limit.ts` → `/api/v1/system/rate-limit-check` on `CORE_API_BASE_URL`. **Fails open** — deleting core-api silently disables rate limiting on `auth/session`, atproto, csp-report, oembed, seed. (BFF already has the route; this is a repoint.) |
| apps/web + apps/public **audio playback** | `getAudioProxyUrl` (`packages/web-api/audio.ts`) → `NEXT_PUBLIC_CORE_API_BASE_URL` `/audio?url=` from the browser (dashboard config + `PublicPrompt.tsx`) — same proxy embed uses, but web/public are separate consumers |
| apps/web **residual serverProxy reads** | Methods in `server-proxy-http.ts` with **no BFF branch** still hit `CORE_API_BASE_URL` even with `VOXPOP_API_BASE_URL` set: `getById` (reply), `getCachedHandleResolution`, `getCachedUserData`/`getCachedUserProfileData` (handle→profile), `getCachedOrgProfileData` (slug), `getPromptsForOrgContext`, `getAllPublicHandles` |
| apps/embed | public prompt reads (`/prompts/public/:id`), audio proxy (`/audio?url=`) |
| apps/telephony | canonical users/prompts/replies **fallback** (`CORE_API_BASE_URL`), **and reply creation**: `POST /api/v1/system/replies` with a string `audioUrl` — the BFF's `replies-system.ts` wants a BlobRef embed instead (see Stream C) |
| audio write paths | authenticated `/audio/upload`, anonymous `/audio/upload-pending` |

### The schema collision (why audio can't just be patched)

The reply write fails in prod: Antiphony rejects `POST /api/v1/posts` with
`Expected object, received string` at `embed.audio.ref`, because Vox Pop sends a
string URL while Antiphony (real atproto PDS) wants a blob ref object
(`{ $type:"blob", ref:{ $link:cid }, mimeType, size }`).

`packages/shared`'s `BlobRefSchema.ref` is `z.string()` and is shared by **both**
the BFF and the frozen-legacy `packages/core` that the still-running core-api
uses (`atproto-lexicon.ts`, `audio-posts.ts` sign it as a URL). So the schema
can't flip to atproto-native until core-api's legacy readers are gone. Decision
(Brad, 2026-07-13): **Antiphony owns the blob** (upload bytes → real CID ref),
and we retire core-api rather than fork/union the schema.

**RESOLVED in D pt.1 (2026-07-14) — the flip was free, and E1 landed early.**
The constraint above assumed a schema change here could break the running
core-api. It can't: the `vox-pop-core-api` App Hosting backend builds from the
**retired mirror repo** (`bbthorson-vox-pop-core`, last built 2026-06-26,
auto-rollout *Disabled*) — no commit in *this* repo ever redeploys it. So
`packages/core` only has to keep **compiling** here, not keep working in prod.
We therefore flipped `ref` to `{ $link }` **hard — no union, no dual-read** —
and patched the three legacy readers. Prod core-api is untouched and keeps
serving its frozen build until the backend is decommissioned (E2, ops).

## Deploy-ordering constraint (safety-critical)

apps/web (Firebase App Hosting) and the BFF (Cloud Run) are **separate deploys**.
`VOXPOP_API_BASE_URL` is always set in prod, so apps/web hits the BFF
immediately. Therefore, **per stream: deploy the BFF (new routes) and verify
BEFORE the apps/web flip.** This is why the work is sequenced as per-stream PRs,
each independently deployable in BFF-then-web order.

## Streams

### Stream A — atproto fully off core-api  *(in progress)*

- **A1 (done — merged #722):** port `/api/v1/system/atproto-state/:key` +
  `/api/v1/system/atproto-session/:key` to the BFF (verbatim; same Firestore
  collections `atproto_oauth_states` / `atproto_oauth_sessions` → no data
  migration). Repoint apps/web `src/lib/atproto/client.ts` to
  `VOXPOP_API_BASE_URL` (with `CORE_API_BASE_URL` fallback). Both route tests
  ported (30 cases; +reserved-`__.*__`-key + corrupt-session cleanup from
  Gemini review).
- **A2 (identity write path — done, PR pending):** relocated the identity
  write surface into the BFF `user-identity-write.ts` — `findUserByDid`,
  `ensureUserStub`, **transactional handle-claiming** (`handles` collection),
  `setBlueskyIdentity`, `updateUserProfile`, plus Firebase-Auth
  `createUser`/`createCustomToken`/`deleteUser`. Added BFF routes
  `/api/v1/system/users/:uid/bluesky-identity` and
  `/api/v1/system/atproto/signin` (+ tests). Repointed apps/web
  `atproto/callback` (both flows) to `VOXPOP_API_BASE_URL` (CORE fallback).
  - **Inbox-seeding decision (Brad, 2026-07-13): defer to first telephony
    use.** The BFF signin route does NOT seed a General Inbox — a verbatim
    legacy `prompts/inbox_<uid>` seed is invisible to BFF (Antiphony-post)
    reads. Telephony (Stream C, still on core-api) keeps its inbox until
    migrated; `inbox_<uid>` is created lazily on first voicemail. The signin
    cleanup batch therefore no longer touches `prompts/`.
  - **A2 pt.2 (done — deleted, not repointed):** `atproto/publish-prompt` +
    `publisher.ts` turned out to be un-repointable — they read a legacy
    core-api `PromptRecord` (`audioUrl`) and transform it via
    `@antiphony/core`'s `promptRecordToLexicon` (deleted in Stream E), and the
    BFF serves prompts as Antiphony posts, not legacy records. The frontend
    already gated the call to `!useBff` (BFF path showed "coming soon"), so
    there was nothing to repoint. **Decision (Brad, 2026-07-13): delete now.**
    Removed both files + the `use-prompt-creation.ts` legacy call branch (the
    opt-in now always shows the "coming soon" notice). This also drops apps/web's
    only consumer of `@antiphony/core/services/atproto-lexicon`, easing Stream E.
    An Antiphony-native republish is a future feature if wanted.
  - **✅ Ops precondition (done, 2026-07-13):** `createCustomToken` requires
    `iam.serviceAccounts.signBlob`. The BFF runs on Cloud Run under
    `firebase-app-hosting-compute@vox-pop-simple.iam.gserviceaccount.com`
    with **ADC (no private key)**, so it must self-sign via the IAM
    `signBlob` API — which needs that SA to hold **Service Account Token
    Creator on itself**. It didn't (only `github-deployer` had
    `serviceAccountUser`); granted with:

    ```
    gcloud iam service-accounts add-iam-policy-binding \
      firebase-app-hosting-compute@vox-pop-simple.iam.gserviceaccount.com \
      --member="serviceAccount:firebase-app-hosting-compute@vox-pop-simple.iam.gserviceaccount.com" \
      --role="roles/iam.serviceAccountTokenCreator" \
      --project vox-pop-simple
    ```

    **This is live-environment IAM state, NOT captured in the repo.** If
    `vox-pop-simple` is rebuilt or the runtime SA is re-provisioned, re-run
    the grant or signin will 500 (`Permission 'iam.serviceAccounts.signBlob'
    is required`) at login time even though deploy + CI are green.

### Stream B — audio-proxy + embed reads off core-api

1. **BFF has no `/api/v1/audio` proxy route today** — add it (broker Antiphony's
   `GET /api/v1/audio`, mirroring core-api `audio.ts`'s URL-allowlist behavior).
2. Point `apps/embed` + `packages/embed-ui` at the BFF for public prompt read
   (BFF already composes this per F5.5) and audio resolve. Update embed
   config/`.env.production` (`VITE_CORE_API_BASE_URL`) to the BFF origin.
3. Repoint the **other two** audio-proxy consumers: `packages/web-api/audio.ts`
   (`getAudioProxyUrl`, browser-side via `NEXT_PUBLIC_CORE_API_BASE_URL`) used
   by the apps/web dashboard config and apps/public `PublicPrompt.tsx`.
(upload-pending handled in Stream D.)

### Stream C — telephony fully off core-api

Two distinct jobs, not just a fallback removal:

1. **Reads:** verify every telephony call targets `VOXPOP_API_BASE_URL` and the
   BFF has all needed routes (connectors, users, prompts, replies,
   call-forwarding, system/*). Remove the `CORE_API_BASE_URL` fallback in
   `core-api-client.ts` + `apphosting.yaml`.
2. **Reply write (depends on Stream D1):** `ivr-service.ts
   handleRecordingComplete` POSTs `{authorUid, promptId, audioUrl}` to core-api's
   `/api/v1/system/replies`; the BFF's `replies-system.ts` expects a **BlobRef
   embed**. Someone has to fetch the provider recording bytes and upload them to
   Antiphony. Decision needed: (a) BFF `replies-system` accepts `audioUrl` and
   does the fetch→blob-upload server-side (keeps telephony thin, keeps the
   provider-URL allowlist in one place — recommended), or (b) telephony downloads
   and uploads via the BFF's new upload route.

### Stream G — web/public platform plumbing off core-api

Small, mechanical, but **login-critical** — can ship first, independent of A–D:

1. Port `/api/v1/system/auth/mint-session-cookie` to the BFF (verbatim from
   core-api `system-auth-mint.ts`; same system-auth posture) and repoint
   `packages/web-api/session-management.ts` to `VOXPOP_API_BASE_URL`.
2. Repoint `packages/web-api/rate-limit.ts` to the BFF's existing
   `/api/v1/system/rate-limit-check`. Until this lands, deleting core-api
   **silently disables** rate limiting on every remaining apps/web + apps/public
   route (fail-open by design).
3. Residual serverProxy reads (table above): for each, either flip to a BFF
   route (some don't exist yet on the BFF — resolve/handle→profile, org-by-slug,
   reply-by-id, org-context prompts, public handles) or confirm the F5 FE rework
   deletes the call site. Then retire the `CORE_API_BASE_URL` default in
   `server-proxy-http.ts` (`getJson` base fallback + `withQueryCoreApi`) and
   `core-api-fetch.ts`.

### Stream D — audio write paths onto Antiphony blobs

Split in two at the storage seam: **pt.1 needs no BFF storage at all** (pure
broker) and is what unbreaks prod; **pt.2** is the only piece that forces a
storage binding into the BFF (the anonymous holding area).

**D pt.1 — authenticated writes. ✅ DONE (2026-07-14).** Restores create-prompt
and create-reply, which were failing in prod against Antiphony.

1. **E1 folded in** (see "schema collision" above): `BlobRefSchema.ref` →
   `z.object({ $link })`. Fallout was 3 readers + 4 fixtures.
   `resolveAudioUrl()` deleted (zero consumers; its "prefer `ref` as a URL"
   semantics are now wrong by construction).
2. BFF `antiphony-client.ts`: `uploadBlobToAntiphony(c, {bytes, filename,
   mimeType, actingActor})`. `fetchUpstream` was JSON-only — it now takes an
   optional `formData` (never hand-set `Content-Type`, or the multipart boundary
   is lost) and a `timeoutMs` override (uploads get 60s, not the 5s JSON budget).
3. BFF authenticated `POST /api/v1/audio/upload` (25MB + MIME gate enforced
   locally so we don't stream a doomed 25MB upstream) → `{ data: { blob } }`.
   `actingActor` is required: Antiphony's `requireAuth` 401s a service token
   that asserts no acting user.
4. Clients: `packages/web-api/upload-audio.ts` gains `uploadAudioViaBff` →
   returns the **parsed** `BlobRef` (parse, not cast — a bad ref must fail at
   the upload, not as an opaque Antiphony 400 on the *next* call).
   `apps/web use-prompt-creation.ts` + `apps/public PublicPrompt.tsx` embed it
   verbatim; **nothing hand-builds a `BlobRef` anymore**. Upload and create now
   follow the *same* `isVoxPopBffConfigured()` gate — they must, since each
   backend's audio reference is meaningless to the other.
5. embed-ui stays protocol-agnostic: `AudioUploader` returns an opaque
   `audioRef?: unknown` that `ReplyDot` shuttles into `submitReply`; the app
   owns all protocol shaping. Typing it as `BlobRef` would drag the Antiphony
   schema into every embed consumer.
6. `voxPopApi.raw` + `authenticatedApi.voxPop.raw` added — the JSON verbs can't
   carry multipart.

**D pt.2 — anonymous (embed-redirect) upload. ✅ DONE (2026-07-14).**

The embed-redirect flow was **already broken** against the BFF read path, which
is what forced this: the `promptId` the embed carries is then an **Antiphony post
id**, and core-api's `upload-pending` validates it as a legacy `prompts/` doc —
a lookup that can never resolve. So the whole flow moves, not just the upload.

1. BFF `lib/pending-uploads.ts` — the staging area, and the BFF's **only** use of
   Firebase Storage. Bytes can't go straight to Antiphony (its upload is behind
   `requireAuth`, and the embed has no actor yet), so they're parked for 10min,
   scoped to the parent post. Unlike core-api's version the row stores **no
   `audioUrl`**: the staged object is never served, and is **deleted** once the
   reply binds — there, the staged file *was* the canonical audio; here it's a
   duplicate of what Antiphony now holds.
2. BFF anonymous `POST /api/v1/audio/upload-pending` — validates the parent
   against **Antiphony** (`GET /posts/:id`), not Firestore. Same IP rate-limit +
   size/MIME gates as before.
3. `CreateReplyRequestSchema` gains optional `pendingUploadId` — an *alternative*
   audio source to `embed`, never a companion (supplying both is a 400). The
   reply route resolves it, uploads the staged bytes to Antiphony **as the
   now-authenticated user** (the first moment an acting actor exists), and builds
   the embed itself. Consumed **only after** the reply write lands, so a failed
   write leaves the recording recoverable inside the TTL.
4. Clients: `ReplyDot`/`EmbedPrompt` gain `voxPopApiBaseUrl` (destination switch
   only — same request shape; kept separate from `coreApiBaseUrl` because the
   embed's *other* core-api calls move in Stream B), wired from apps/embed's
   `VITE_VOXPOP_API_BASE_URL`. apps/public's `submitPendingReply` follows the
   same BFF gate as its in-page reply.

**Note (pre-existing, for Stream B):** apps/embed's `VITE_CORE_API_BASE_URL` is
`https://api.voxpop.audio`, which **does not resolve** today — so the embed's
prompt-read + audio-proxy calls are already dead in prod. Stream B moves them to
the BFF and that hostname retires with them.

### Stream E — atproto-native schema + delete core-api

- E1: `packages/shared` `BlobRefSchema.ref` → `z.object({ $link: z.string().min(1) })`
  (no union needed once legacy readers are gone). Fix shared records/audio
  fallout.
- E2: delete `apps/core-api` + `packages/core`, prune `@vox-pop/core`, fix
  fallout. Decommission the `vox-pop-core-api` App Hosting backend (ops — Brad).
  Env cleanup across deploys: `CORE_API_BASE_URL`,
  `NEXT_PUBLIC_CORE_API_BASE_URL`, `VITE_CORE_API_BASE_URL`, and core-api's
  `SYSTEM_AUTH_TOKEN` audience. Update `url-migration.md` +
  `stream4-forward-plan.md` (F7 done).

### Stream F — verify

Per stream: `npm run typecheck`, affected workspace tests, and end-to-end on the
migrated surface. Final: full atproto login/publish, embed capture, reply +
prompt-create with a real Antiphony blob ref.

## Status

- [x] A1 — OAuth state/session stores (BFF routes + apps/web repoint; merged #722)
- [x] A2 — identity write path (bluesky-identity + signin routes + callback repoint; inbox seeding deferred)
- [x] A2 pt.2 — publish-prompt + publisher deleted (legacy-only, un-repointable; opt-in now "coming soon")
- [x] G1 — session-cookie mint on the BFF (`system-auth-mint.ts` ported verbatim, mounted at `/api/v1/system/auth`) + `session-management.ts` repoint to `VOXPOP_API_BASE_URL` (CORE fallback)
- [x] G2 — rate-limit repoint (`rate-limit.ts` → `VOXPOP_API_BASE_URL` with CORE fallback; BFF route already existed)
- [x] G3 — residual serverProxy reads flipped onto the BFF: **reply-by-id**
  (native `GET /replies/:id`), **identity** (native `GET /resolve/:handle`,
  `GET /users/:handle`, `GET /users/handles` per Stance A + the
  `getCachedUserProfileData` resolve half), **org** (`getCachedOrgProfileData`
  + `getPromptsForOrgContext` repointed at the BFF's existing relay routes).
  Retiring the `CORE_API_BASE_URL` *default* in `server-proxy-http.ts` /
  `core-api-fetch.ts` is deferred to **Stream E** — `getPeopleList`'s org-context
  path + every unset-`VOXPOP` fallback still lean on it by design until core-api
  is deleted.
- [x] **D pt.1 — authenticated audio writes onto Antiphony blobs** (+ E1 schema
  flip folded in). Unbreaks create-prompt + create-reply in prod. BFF
  `POST /audio/upload` brokers bytes → Antiphony returns the CID blob ref →
  clients embed it verbatim. `BlobRefSchema.ref` is now `{ $link }`.
  - **Deploy order (safety-critical): BFF first, then apps/web + apps/public.**
    The web flip sends multipart to a BFF route that doesn't exist until the
    Cloud Run deploy lands.
- [x] **D pt.2 — anonymous `upload-pending` + `pendingUploadId` bind + embed.**
  The embed-redirect flow moves wholesale onto the BFF (it was already broken
  against the BFF read path — the id it carries is an Antiphony post id).
  Gives the BFF its first (and only) storage binding: a TTL'd staging buffer,
  deleted once the bytes reach Antiphony.
  - **Deploy order: BFF first, then apps/embed + apps/public.**
- [ ] B, C, E, F

### Suggested order from here

`B` (audio reads/embed — also fixes the dead `api.voxpop.audio` in apps/embed) →
`C` (telephony; its reply-write needs D's blob upload) → `E2` (delete
`apps/core-api` + `packages/core`, prune env, decommission the backend) →
`F` (verify). D and E1 are done.
