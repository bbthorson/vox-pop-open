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
| apps/web **login** | `ensureSessionCookie` (`packages/bff-client/session-management.ts`) → `/api/v1/system/auth/mint-session-cookie` on `CORE_API_BASE_URL`. **Every login**; hard failure if core-api dies. No BFF route exists. |
| apps/web + apps/public **rate limiting** | `packages/bff-client/rate-limit.ts` → `/api/v1/system/rate-limit-check` on `CORE_API_BASE_URL`. **Fails open** — deleting core-api silently disables rate limiting on `auth/session`, atproto, csp-report, oembed, seed. (BFF already has the route; this is a repoint.) |
| apps/web + apps/public **audio playback** | `getAudioProxyUrl` (`packages/bff-client/audio.ts`) → `NEXT_PUBLIC_CORE_API_BASE_URL` `/audio?url=` from the browser (dashboard config + `PublicPrompt.tsx`) — same proxy embed uses, but web/public are separate consumers |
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

### Stream B — audio-proxy + embed reads off core-api  *(✅ DONE 2026-07-14)*

**The audio proxy didn't need porting — it needed deleting.** The plan assumed
the BFF had to grow a `GET /api/v1/audio` route to broker Antiphony's. It
doesn't: Antiphony's hydrator already resolves `embed.audio.ref.$link` to a
**short-lived signed Storage URL** and returns it as `embed.url` (see its
`audio-posts.ts::hydrateOne` → `signAudioUrl`). The proxy's whole job — turn an
object path into a signed URL — is therefore *already done upstream*, and every
audio URL a client now holds comes from `embed.url`. Verified against prod:
`GET /api/v1/prompts/:id` → `storage.googleapis.com/antiphony-core…?GoogleAccessId=…`,
which `curl`s 200 `audio/mpeg` anonymously. `media-src` in both Next CSPs
already allows the Antiphony buckets.

So `getAudioProxyUrl` was dead weight in prod *and* actively wrong: it only
passed through by luck (its signed-URL check matched `GoogleAccessId=`). For
anything unsigned it built a URL that 404s — `NEXT_PUBLIC_CORE_API_BASE_URL` is
not set on web/prompts, so it produced a *relative* `/api/v1/audio?url=…` on
origins with no such route. Both copies are gone (`packages/bff-client/audio.ts`
deleted; `apps/embed`'s copy deleted); all 8 playback sites use
`record.audioUrl` as-is.

1. **No BFF change at all.** Its `GET /prompts/:postId` (optionalAuth) and
   `GET /users/:handle` (public) already serve the embed, and CORS already
   admits `embed.voxpop.audio` + `localhost:5173`.
2. **apps/embed** reads the BFF directly: two anonymous, zod-validated GETs
   (prompt + creator) joined client-side, replacing core-api's composite
   `GET /prompts/public/:handle/:promptId`. Ownership (`authorId === user.id`)
   is checked client-side, same 404 as the old route; user-handles only, which
   is what the old route supported. `VITE_CORE_API_BASE_URL` is **deleted** —
   and with it the dead `api.voxpop.audio` hostname (it never resolved, so the
   embed's prompt-read + audio-proxy calls were already broken in prod).
3. **embed-ui** drops the `coreApiBaseUrl` prop; `voxPopApiBaseUrl` is now the
   single (required) API origin.
4. **Fixed in passing:** apps/public's `?mode=embed` branch passed its OWN
   origin as the upload base, so its embed-mode pending upload 404'd. It now
   passes the BFF origin. And `ReplyListItem`'s hover-preload `fetch()` (built
   to warm the same-origin proxy) was silently CORS-failing against the signed
   URL — it now warms via a media element, which needs no CORS.

(upload-pending handled in Stream D.)

## ⛔ Decommission preconditions (READ FIRST)

**The `vox-pop-core-api` App Hosting backend cannot be turned off yet.** Two
live consumers still call it in prod (`api.voxpop.phonicfactory.com`), and only
one of them (telephony) was in the original plan.

**Trap:** App Hosting merges the ROOT `apphosting.yaml` as the *base* config for
every backend, and the per-environment files only override. `apphosting.web.yaml`
and `apphosting.prompts.yaml` contain no `CORE_API_BASE_URL` — but the deployed
`vox-pop` and `vox-pop-prompts` Cloud Run services **do** carry
`CORE_API_BASE_URL` + `NEXT_PUBLIC_CORE_API_BASE_URL`, inherited from the root
file. Grepping the per-env YAMLs will tell you the web apps are off core-api.
They are not. Check the deployed service:

```
gcloud run services describe vox-pop --region us-east4 --project vox-pop-simple \
  --format="value(spec.template.spec.containers[0].env)" | tr ',' '\n' | grep CORE_API
```

| Blocker | What breaks if the backend dies today |
|---|---|
| ~~**Stream C** — telephony~~ | ✅ **CLEARED 2026-07-14.** Telephony no longer references core-api at all. |
| ~~**Stream H** — the browser client~~ | ✅ **CLEARED 2026-07-14.** `NEXT_PUBLIC_CORE_API_BASE_URL` is gone; the browser client resolves to the BFF. |

**Both blockers are cleared — the backend can be turned off** (once H pt.2 is
deployed; see its deploy order). Remaining: **decommission the backend (ops) →
E2 (delete the code) → I (embed consolidation) → embed lint config.**

### Stream C — telephony fully off core-api  *(✅ DONE 2026-07-14)*

**Voicemails are now reply posts.** The whole point of C: a caller leaves a
message, and it lands as a `dev.antiphony.audio.post` reply hanging off the
prompt they answered — visible in the inbox, attributed to a real person.

Three decisions (Brad, 2026-07-14) reshaped the plan as written above.

**1. Bytes, not URLs — the recommendation flipped to (b).** The open question
("who fetches the Twilio recording?") resolved *against* the BFF doing it. The
channel fetches its own provider bytes and POSTs them to a new system-auth
**`POST /api/v1/system/audio/upload`** (multipart `file` + `authorUid`), which
brokers the same hop to Antiphony as the authenticated route and returns a blob
ref. Three reasons the allowlist idea lost:

  - it would have put an authenticated **fetch-any-URL primitive** in the BFF,
    guarded only by an allowlist we'd have to keep correct forever;
  - it would have moved **Twilio's credentials** out of the only service with
    any business holding them; and, decisively,
  - **it doesn't generalize.** The planned Android voicemail app *has bytes*,
    not a URL anyone else can fetch. A bytes-in contract serves both callers.

`replies-system.ts` needed **no change at all** — it already took an `embed`.

**2. Caller identity: `guest_sip` is dead.** Pre-C every anonymous caller was
written as the literal string `guest_sip`. Against Antiphony that "works"
(`X-Antiphony-Acting-Actor` is trusted verbatim), which is exactly the trap: it
has no `users/` doc, so it hydrates to nothing in the inbox and collapses every
stranger who ever called into one meaningless "person". Now
**`POST /api/v1/system/users/by-phone`** find-or-creates the Firebase phone-auth
user behind the caller's number — **the same uid the web OTP gate mints for that
number**. Leave a voicemail today and reply through the embed tomorrow: one
identity, one People row. (A withheld caller ID still falls back to `guest_sip`;
an unattributed message beats a dropped one.)

**3. The inbox prompt is gone; routing is configured.** `inbox_<uid>` is not
coming back (A2 stopped seeding it, and BFF prompts are Antiphony posts). The
owner instead configures **a default prompt** plus **keypad extensions**, stored
in `user_app_state/{uid}.voicemail` — one user-keyed doc, so the IVR fetches the
entire menu in one point read, per-owner extension uniqueness falls out of the
map key, and no reverse index or composite index is needed. Unset default falls
back to the newest live prompt, so voicemail works for users who have never
opened a settings screen (i.e. everyone, today).

**What shipped**

| Surface | Route |
|---|---|
| BFF | `GET /api/v1/system/voicemail/routing?uid=` — default + extensions, hydrated, **one call** (channel-agnostic; the Android app is its second caller) |
| BFF | `GET /api/v1/system/users/:uid` — uid-keyed profile (the public route is handle-only *by design*; a uid lookup would be a profile-enumeration primitive) |
| BFF | `POST /api/v1/system/users/by-phone` — the identity mint |
| BFF | `POST /api/v1/system/audio/upload` — system-auth bytes → blob ref |
| BFF | `GET/PUT /api/v1/users/me/voicemail{,/default,/extension}` — owner config. **Every write verifies `viewer.isAuthor` on the target**, or an owner could point an extension at a stranger's prompt and funnel their callers into someone else's inbox. No settings UI yet — the API *is* the contract, and without it the routing has exactly one reachable state. |
| telephony | IVR reads onto those routes; extensions replace the positional 1-2-3 menu (`gather` gained `finishOnKey: '#'` — a fixed `numDigits` can't accept both `1` and `101`) |
| telephony | `twilio-recording.ts` — basic-auth fetch, `.mp3`, **retries the 404 race** (Twilio fires the webhook before its own media store settles) and rejects a zero-byte 200, which would otherwise sail through as a silent "voicemail" |
| telephony | `core-api-client.ts` → **`api-client.ts`**; the `'core'` `ServiceTarget` and `CORE_API_BASE_URL` are deleted from the client, `apphosting.yaml`, and `.env.example` |

`RecordingSid` is the idempotency key on both writes — Twilio retries webhooks,
and a retried recording must not become a second copy of someone's message.

**Deploy order (safety-critical): BFF first, then telephony.** Telephony's new
routes 404 until the Cloud Run deploy lands.

### Stream H — the browser client off core-api  *(✅ DONE 2026-07-14)*

**The gap this closes.** Earlier streams flipped the *server-side* reads
(serverProxy → BFF) and the two create paths (`voxPopApi`). Nobody flipped the
**browser's default client**. In `packages/bff-client/client.ts`, `api` resolves its
base from `NEXT_PUBLIC_CORE_API_BASE_URL`; only the `.voxPop` namespace targets
the BFF. So `authenticatedApi.patchData('/users/me', …)` goes to **core-api,
from the user's browser, in prod, today**.

Live core-api call sites (excluding the `SAME_ORIGIN_PATHS` carve-out —
`/auth/session` + `/atproto/*` stay on apps/web by design):

| Path | Call site | On the BFF? |
|---|---|---|
| `PATCH /users/me` | `SettingsForm.tsx` ×2, `use-onboarding.ts` | ⚠️ **Gap** — BFF has `GET /users/me` only |
| `POST /users/me/delete` | `SettingsForm.tsx` | ⚠️ **Gap** |
| `POST /atproto/disconnect` | `SettingsForm.tsx` | ⚠️ **Gap** (and NOT in the same-origin carve-out, so it really is core-api) |
| `PATCH /prompts/:id/status` | `PromptActionBar.tsx`, `PerformanceDetailPanel.tsx` | ⚠️ **Gap** |
| `POST /users/me/call-forwarding/verify`, `DELETE /users/me/call-forwarding` | `CallForwardingSetup.tsx` (via the **unauthenticated** `api` client — worth a look while you're there) | ⚠️ **Gap** — BFF has only the system-auth `by-phone`/`by-dedicated` lookups |
| `POST /users/switch-org` | `OrgContextSwitcher.tsx` | ✅ |
| `PATCH /replies/:id/status` | `use-reply-status.ts` | ✅ |
| `PATCH /replies/:id/notes` | `ReplyDetailPanel.tsx` | ✅ |
| `POST /notifications/register-token`, `/disable-token` | `use-notifications.ts` | ✅ |
| `POST /replies` | `PublicPrompt.tsx` (legacy branch; the BFF branch already goes through `voxPop`) | ✅ — delete the legacy branch |

**What shipped** (two PRs, in the mandated order — BFF first, then the web flip).

**pt.1 — the gap routes on the BFF.**

| Route | Note |
|---|---|
| `PATCH /users/me` | Reuses the transactional handle-swap already in `user-identity-write.ts`. |
| `POST /users/me/handle` + `GET /users/me/handle/available` | Onboarding. **Not in the gap table above** — the table missed them, and without them a new user cannot get a handle at all. One schema validates both, so a candidate that reads as available can never fail at the claim. Dropped from the core-api version: the **default-org auto-join** (nothing reads that membership; orgs are deferred) and the `domain` echo (its one caller ignores it). Kept the **org-slug cross-check** — `/resolve/:handle` composes a user half and an org half, so a handle equal to an org slug makes that lookup ambiguous. |
| `POST /users/me/delete` | Deactivate + release handle (transactional) + revoke refresh tokens. |
| `POST /atproto/disconnect` | The one member of the AT Proto cluster with no OAuth handshake in it, hence the only one that can live off apps/web's origin. |
| `PATCH /prompts/:postId/status` | Archive / re-activate. |
| `GET /replies/search` | **Also not in the gap table.** The dashboard's search box called core-api's `/replies/search`, which has no BFF equivalent. |

**The prompt-status decision the plan said to "decide first": status is app-layer
state (`prompt_app_state`), NOT an Antiphony mutation.** An archived post is
still a perfectly valid published record; "archived" means *this app* stops
surfacing it. Pushing it upstream would mean rewriting protocol history for a
state that is none of the protocol's business — same reasoning as `replyCount`,
which sits in the same doc. For archive to *mean* anything, the reads moved with
it: `GET /prompts/:id` now 404s an archived prompt for everyone but its author
(this is what closes it to new replies — the public capture page renders off that
read), and the public by-author list filters them out. The owner's own list keeps
them, because the show-archived toggle needs something to toggle.

**Reply search is a bounded SCAN, not an index.** Antiphony has no text query, so
the route pulls one page of the viewer's inbox (`rootAuthor=<viewer>`, limit 100)
and filters on the transcript in-process. The alternatives were mirroring every
transcript into a Vox Pop search index (a real feature with real sync failure
modes, that nobody asked for) or deleting the search box. When someone has more
replies than the scan window AND misses a hit, that is the moment to build the
index.

**pt.2 — the browser flip.**

1. `packages/bff-client/client.ts`: `resolveBase` reads `NEXT_PUBLIC_VOXPOP_API_BASE_URL`.
   The separate `voxPopApi` client and the `authenticatedApi.voxPop` namespace are
   **deleted** — with `api` now targeting the BFF, they were a second name for one
   base, and `isVoxPopBffConfigured()` had nothing left to gate. `SAME_ORIGIN_PATHS`
   keeps `/auth/session` + the OAuth cluster and drops the retired `publish-prompt`.
2. **The thing the plan missed, and the real substance of pt.2: the client read
   hooks had no wire→view adapter.** The BFF returns Antiphony *composed* shapes;
   `serverProxy` has always mapped those to `PromptView`/`ReplyView` on the RSC
   path, but the browser's React Query hooks never did — they were talking to
   core-api, which spoke the legacy shapes natively. Flipping the base without
   adapting would have left every dashboard read returning objects with no
   `record.id` and no `record.audioUrl`: players silent, rows blank, **nothing
   thrown**. Worse, the staleTime refetch would have *stomped* the correct SSR seed
   with the unrenderable shape seconds after the page settled. New
   `packages/bff-client/bff-reads.ts` is the browser's half of that mapping; the five
   read hooks (`use-reply-feed`, `use-reply-search`, `use-dashboard-data`,
   `RepliesTab` deep-link, `PersonDetailPanel`) go through it.
3. Path repoints the flip forced: `/people/list` → **`/people`** (the old path
   existed on *no* service — that refetch was already 404ing); `/replies?promptId=`
   → **`/prompts/:id/replies`** (a prompt's replies are a thread read); the
   `?orgId=` and `?authorUid=` filters are gone (the BFF's feed answers one
   question — "replies to MY prompts" — so PersonDetailPanel narrows client-side).
4. Legacy branches deleted: create-prompt's and create-reply's core-api arms, and
   `uploadAudioViaCore` with its last caller.
5. `NEXT_PUBLIC_CORE_API_BASE_URL` deleted from the root `apphosting.yaml` and both
   `next.config.mjs` CSPs (`connect-src` now carries the BFF origin). Call-forwarding
   needed nothing — the gap table was wrong; it was already on `authenticatedApi.telephony`.

**Deploy order is safety-critical** (unlike Stream B): pt.1's routes must be live
*before* pt.2 reaches a browser, per the constraint at the top of this doc.

### Stream I — embed consolidation (one embed, not two)  *(✅ DONE 2026-07-14)*

There are two implementations of the embed, and the redundant one is **dead by
construction**:

- `apps/embed` (`embed.voxpop.audio`, static Vite) — the real one. oembed's
  iframe `src` and the prompt page's `<link rel=canonical>` both point here.
  Cookie-less origin, frame-anywhere.
- `apps/public`'s `?mode=embed` branch (`EmbedPublicPrompt` + `public/widget.js`)
  — **cannot be framed by a customer's site at all.** `apps/public/src/middleware.ts`
  sets `frame-ancestors 'self' <embed origin>` on prompt pages (clickjacking
  control — `prompts.` carries the responder session cookie). So
  `widget.js`, which frames `prompts.voxpop.audio/@h/id?mode=embed` from a
  third-party page, is refused by the browser. It's a leftover from when
  apps/web served the embed itself.

Two implementations of one surface = drift, and it already bit: the `?mode=embed`
branch passed apps/public's **own** origin as the pending-upload base, so
embed-mode uploads 404'd against a route that only exists on the BFF (found and
fixed in Stream B).

**Do:** delete `EmbedPublicPrompt`, the `mode` param plumbing in
`[handle]/[promptId]/page.tsx` + `generateMetadata`'s embed-canonical branch,
and `apps/public/public/widget.js`; simplify `middleware.ts` (with no framed
prompt page left, `frame-ancestors 'none'` everywhere — **verify nothing else
frames prompts.** first). `@vox-pop/embed-ui` stays: it's the shared component
package, and it's what keeps the two surfaces looking identical. **Keep the apps
separate** — the separate cookie-less origin is the security property that makes
the embed safe to frame anywhere, and a static bundle is the right shape for a
third-party iframe.

**Then:** give `apps/embed` an `eslint.config.js` (ESLint 9 flat config). It has
none, so `npm run lint -w @vox-pop/embed` fails on master today — the workspace
has never been linted.

**What shipped.** `EmbedPublicPrompt`, its `EmbedPrompt`/`PromptCard` imports,
and the whole `mode` param plumbing are gone from `PublicPrompt.tsx`,
`[handle]/[promptId]/page.tsx` (+ `generateMetadata`'s embed-canonical branch),
and `PublicShell.tsx` — the **`?mode=card` OG-preview branch went with them**
(it had no producer anywhere; opengraph-image has its own route). `middleware.ts`
simplified to unconditional `frame-ancestors 'none'` + `X-Frame-Options: DENY`
(verified: the only thing that framed `prompts.?mode=embed` was
`apps/public/public/widget.js`, now deleted; oembed already points its unfurl
iframe at `EMBED_BASE_URL`/apps/embed, not this host). Stale `?mode=embed` /
`@antiphony/core` / `core-api` comments in `next.config.mjs` + the oembed route
were corrected. `apps/embed` got its flat config (js + typescript-eslint
recommended + rules-of-hooks; no `next/core-web-vitals`, no firebase-admin guard)
and its `lint` script dropped the ESLint-9-invalid `--ext` flag. `@vox-pop/embed-ui`
untouched (still the shared component package both surfaces render); the apps stay
separate — the cookie-less embed origin is the security property.

### Stream G — web/public platform plumbing off core-api

Small, mechanical, but **login-critical** — can ship first, independent of A–D:

1. Port `/api/v1/system/auth/mint-session-cookie` to the BFF (verbatim from
   core-api `system-auth-mint.ts`; same system-auth posture) and repoint
   `packages/bff-client/session-management.ts` to `VOXPOP_API_BASE_URL`.
2. Repoint `packages/bff-client/rate-limit.ts` to the BFF's existing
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
4. Clients: `packages/bff-client/upload-audio.ts` gains `uploadAudioViaBff` →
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

**Note (closed by Stream B):** apps/embed's `VITE_CORE_API_BASE_URL` was
`https://api.voxpop.audio`, which **never resolved** — so the embed's
prompt-read + audio-proxy calls were already dead in prod. Stream B moved them
to the BFF and deleted that var; the hostname retired with them.

### Stream E — atproto-native schema + delete core-api

- E1 (done, folded into D pt.1): `packages/shared` `BlobRefSchema.ref` →
  `z.object({ $link: z.string().min(1) })`.
- **E2 (✅ DONE 2026-07-14): `apps/core-api` and `packages/core` are deleted.**
  What that actually took, beyond `git rm`:
  - **`auth-port` was NOT deleted — it was relocated.** It's a *browser* auth
    contract (Firebase adapters, OTP, React hooks) that had no business in the
    server-side domain package; it moved to `packages/web-auth/ports/`. Moving it
    surfaced a latent exhaustiveness bug (`credential-in-use` unhandled in a test
    switch) that `packages/core`'s tsconfig had never typechecked.
  - **`server-proxy-http.ts` rewritten BFF-only.** Every method had carried a
    `VOXPOP_API_BASE_URL ?? core-api` fallback arm; that arm now pointed at
    nothing, so it's gone and the base is **required** (unset ⇒ throw, not a 404
    storm). The by-uid profile read that used to silently fall back to core-api's
    addressable `/users/{uid}` now **throws for any non-viewer uid** — exactly
    what the pre-E2 comment said must happen. `server-proxy-types.ts` no longer
    derives signatures from the deleted service classes; it states them
    explicitly against the shared VIEW types. `core-api-fetch.ts` deleted.
  - **The two org reads (`getPromptsForOrgContext`, `getCachedOrgProfileData`)
    stay** — the BFF's `/{orgId}/prompts` + `/slug/{slug}/profile` relay onward
    to the *deployed* core-api backend, which the ops decommission turns off, not
    this source deletion. Orgs are deferred; when the backend goes dark those two
    404 → empty/null, the honest answer for an unused feature.
  - **Env + config cleanup**: `CORE_API_BASE_URL` removed from `apphosting.yaml`,
    the `.env` files, and the four remaining `?? CORE_API_BASE_URL` fallbacks
    (rate-limit, session-management, atproto client + callback — all BFF routes
    now, base required). `@antiphony/core` pruned from 5 packages' deps +
    tsconfig/vitest aliases. Root `dev:stack` boots the BFF (`:8091`), not
    core-api; root `lint` drops the two deleted workspaces.
  - **Still ops (Brad), still separate from this**: turn off the deployed
    `vox-pop-core-api` App Hosting backend. Nothing in the repo points at it, so
    it can die whenever. `VITE_CORE_API_BASE_URL` retired back in Stream B.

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
- [x] **B — audio reads + the dead `api.voxpop.audio` hostname.** No BFF change
  and no audio-proxy port: Antiphony already hands back a signed, playable
  `embed.url`, so both `getAudioProxyUrl` copies were deleted rather than
  repointed. apps/embed now reads the BFF (two public GETs, joined client-side)
  and `VITE_CORE_API_BASE_URL` is gone. **No deploy-order constraint** — the BFF
  routes the embed needs have been live since F5.5/G3; only the clients change.
- [x] **C — telephony off core-api: voicemails are reply posts.** The channel
  fetches its own provider bytes → BFF `POST /system/audio/upload` → Antiphony
  blob → `POST /system/replies`. Caller identity is the **phone-derived Firebase
  uid** (the same one the web OTP gate mints), so a voicemail is a reply from a
  real, hydratable person — `guest_sip` survives only as the withheld-caller-ID
  fallback. `inbox_<uid>` is replaced by owner-configured routing (default prompt
  + keypad extensions) in `user_app_state/{uid}.voicemail`. The `'core'`
  ServiceTarget and `CORE_API_BASE_URL` are gone from telephony entirely.
  - **Deploy order: BFF first, then telephony.**
  - **Known gap (deliberate):** no settings UI for the routing config — the API
    ships, the screen doesn't. Until one exists (or the owner calls the API), every
    user is on the newest-prompt fallback with no extensions.
- [x] **H — the browser client off core-api** (the un-planned decommission
  blocker). pt.1: the gap routes on the BFF (profile update, handle claim +
  availability, account delete, atproto disconnect, prompt archive, reply search).
  pt.2: `resolveBase` → the BFF, the `.voxPop` namespace collapsed away, and the
  client read hooks taught the wire→view adaptation that `serverProxy` already did
  server-side — without which every dashboard read comes back blank and *silent*.
  Prompt `status` lives in `prompt_app_state`, not in the Antiphony record.
  - **Deploy order (safety-critical): BFF (pt.1) first, then apps/web + apps/public.**
- [ ] **ops** — decommission the `vox-pop-core-api` App Hosting backend (Brad).
  Now fully unblocked: nothing in the repo references it. The backend builds from
  the retired `bbthorson-vox-pop-core` mirror, so deleting the source (E2) didn't
  touch it — the deployed service keeps running until this switch is thrown.
- [x] **E2 — `apps/core-api` + `packages/core` deleted; the `CORE_API_BASE_URL`
  fallbacks retired.** `auth-port` relocated to `packages/web-auth` (it's a
  browser contract); `server-proxy-http.ts` rewritten BFF-only (base required,
  by-uid throws for non-viewers); `core-api-fetch.ts` deleted; `@antiphony/core`
  pruned from 5 packages; `dev:stack`/`lint`/env/CSP cleaned. See Stream E above.
- [x] **I** — embed consolidation: apps/public's dead `?mode=embed` (+ the
  producerless `?mode=card`) surface deleted, `middleware.ts` simplified to a
  uniform `frame-ancestors 'none'`, and `apps/embed` given its first ESLint 9
  flat config (the workspace lints clean now). See Stream I above.
- [ ] **F** — verify

### Suggested order from here

**decommission (ops)** → `F`. B, C, D, E1, H, **E2**, and **I** are done.

**Nothing in the repo calls core-api anymore** — client OR server. The
`vox-pop-core-api` App Hosting backend can be turned off (the one remaining ops
step); the source that used to talk to it is already gone.

**Known gaps carried forward** (deliberate, neither a regression):
- No settings UI for voicemail routing (F7 C) — the API ships, the screen doesn't.
- Prompt search (`?q=`) is accepted by the client and ignored by the BFF's prompt
  list; reply search is a bounded scan (see H). `setAsGreeting` still has no BFF
  field.
