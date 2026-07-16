---
status: active
last_validated: 2026-07-16
---

# Tech Debt and Architecture Drift

Living registry of code-theory drift, deferred migrations, and open design
questions. **This is the single source of truth for "what's left."** Update
it when items are resolved or newly discovered.

_Last updated: 2026-07-16 (added the [Beta Punch List](#beta-punch-list-2026-07-16) — the active pre-beta priority list; #5 rate-limit bucket collision, #1 share alignment, #4a atproto opt-in removal landed)_

> **2026-06-02 finalization pass.** The auth/identity migration is **complete
> end-to-end** (typed `AuthPort` + adapters; all consumers on
> `useAuthState`/`useAuthAdapter`/`useAuthenticatedApi`; legacy
> `FirebaseAuthProvider` + `useAuth()` removed; magic link dropped). Its
> workplan docs were retired and several drift entries below were cleared —
> see [Resolved in this pass](#resolved-in-the-2026-06-02-pass) at the bottom.
>
> **2026-06-02 architecture drift pass.** Items 1–5 from the drift registry
> cleared: `fcm-token-store` moved to the outbound adapter layer; pino logger
> injected into all five `packages/core` services; `as any` casts in three
> test files replaced; `getUserRecordByUid` implemented; PR-F3b stage 5 verified
> complete. See [Resolved in the 2026-06-02 (pass 2)](#resolved-in-the-2026-06-02-pass-2).

---

## Triage tags

Each entry below is tagged so this registry doubles as the minimal GitHub-issue
list — only `[issue]` items are worth tracking outside this doc:

- **`[issue]`** — actionable backlog; a candidate for a tracked issue / the
  `Road to Beta` milestone. There are **3**: Architecture Drift #1, #3, and the
  AT Protocol follow-up (3c profile publishing + publish-status UI).
  (Resolved 2026-06-22: Drift #2 — telephony extraction (#662); Drift #4 —
  apps/web response envelope (#663); Drift #5 — core-api deploy-root (#654);
  CSP hardening on `apps/core-api` (#656). Resolved 2026-06-23: `/api/v1/system/*`
  documented in `docs/system-api.md` (#657).)
- **`[doc-only]`** — a recorded decision, an open design question, or a
  deferral gated on a product trigger ("when billing lands", "first request
  for cross-device merge", "only if latency becomes a measured pain"). Stays
  in this doc; do **not** open an issue until its trigger fires.

---

## Beta Punch List (2026-07-16)

Pre-beta-testing punch list, triaged by effort. **This is the active priority
list** — it sits above the drift items below until beta opens. Items are ordered
as they were triaged, not by priority; the recommended order is #5 → #1 → #4a →
#6 → #3, cheapest-unblocking-first.

### ✅ Landed 2026-07-16

- **#5 — "Too many requests" when creating a prompt.** Every rate-limit preset
  shared one `ratelimit_<ip>` Firestore bucket, so a client's 60/min `read`
  checks incremented the same counter `write` (10 per 15 min) then tested
  against — browsing the dashboard exhausted the write allowance and prompt
  creation 429'd. Keys are now `ratelimit_<bucket>_<ip>` via `bucketFor()`,
  which **must stay identical** in `apps/vox-pop-api/src/middleware/rate-limit.ts`
  and `packages/web-api/rate-limit.ts` (both write the same collection).
  Regression tests: `packages/web-api/rate-limit.test.ts`.
- **#1 — Share button misaligned on the public prompt page.** The header centers
  on a 72rem `max-w-editorial` column while the share button pinned to
  `right-4` (the viewport), so it drifted outside that column on wide screens.
  It now shares the header's column box and lands under the sign-in button.
  Dot sizing is viewport-derived (`dvh`/`dvmin`) and is unaffected.
- **#4a — AT Protocol opt-in removed from prompt creation.** The checkbox fed a
  publish route already deleted in F7 A2 pt.2; opting in only produced a
  "coming soon" toast. Removed the whole dead state slice (`publishToAtproto`,
  `SET_PUBLISH_TO_ATPROTO`, setter, submit branch), not just the input. Note
  this does **not** touch the AT Protocol follow-up (3c) below — that section
  still describes `/api/v1/atproto/publish-prompt` and `packages/core`, both of
  which are gone; it needs its own accuracy pass.

### Open — small, ready to pick up

- **#3 — No recording indicator when capturing a reply.** `ReplyDot` /
  `RecordingContent` in `packages/embed-ui/` give no visual signal that capture
  is live. Wanted: a pulsating treatment on the dots, mirroring the circular
  clock-rotation `ListenDot` already uses for playback, so capture and playback
  read as one system. Shared by apps/public **and** apps/embed — one fix covers
  both surfaces.
- **#6 — Replies not listed under a prompt.** `PerformanceDetailPanel.tsx:131`
  renders a `Replies` metric from `prompt.replyCount` and stops there; there's
  no list, and no `PromptDetailPanel` exists at all (the panels dir has Reply /
  Person / Performance only). A `ReplyList` component already exists, so this is
  mostly composition.

### Open — needs diagnosis before it can be sized

- **apps/web and the BFF disagree on the trusted-proxy hop count.** Found during
  the #5 Gemini review (2026-07-16); **not fixed**, needs production data.
  `apps/vox-pop-api/src/lib/client-ip.ts` reads the entry **2** hops in from the
  right (`TRUSTED_PROXY_HOPS`), because the June 2026 H5 investigation measured
  the App Hosting chain as `<client>, <GCLB>, <GFE>` and found that a 1-hop read
  bucketed every request on the stable GCLB IP.
  `packages/web-api/rate-limit.ts` still takes the **rightmost** entry — the
  1-hop read H5 identified as wrong. If apps/web sits behind that same topology,
  its same-origin routes (`auth/session`, `atproto/*`, `csp-report`) all share
  **one** bucket keyed on a Google infra IP, which would make `auth` (5/min)
  effectively global. That should be loudly broken, and hasn't been reported —
  so either these routes see a different chain, or the impact is masked by low
  volume. **Resolve by reading real XFF chains for these routes** (the
  rate-limiter's `xff diagnostic` log line is the detector), then either port
  the hop logic or document why apps/web legitimately differs. Do not "fix" it
  blind: changing the offset changes bucketing for auth routes.

- **#2 — Push notifications won't enable in the inbox app.** Suspected fallout
  from the production URL change. `NEXT_PUBLIC_FCM_VAPID_KEY` is a secret in
  `apphosting.web.yaml:44`, and `use-notifications.ts` fails soft to
  "Notification configuration missing" when it's absent. A URL change doesn't
  invalidate an FCM token by itself, so the leading suspects are **the secret
  not being bound to the new backend** or **`/sw.js` not registering on the new
  origin**. Config diagnosis, not a code change — timebox it (~30m); if it isn't
  the secret binding, it's a rabbit hole and should be scheduled properly.

### Open — significant, deliberately deferred

- **#4b — New-prompt creation redesign.** Replace the pulsating rectangular card
  with the same dot-recorder UX the replier sees on the prompt page (record dot
  up top, then title + description), so creating a prompt feels like building
  the prompt page. Single-button (no two-button reply split). Then a **third
  step: distribute** — surface the shareable URL after creation. That distribute
  view is wanted in **two** places (post-creation and the dashboard prompt share
  action), so build it **once** as a shared component. Sized as a real redesign;
  do not squeeze it into a punch-list session.
- **#7 — Embeds unfinished.** Confirmed: **`apps/embed` does not typecheck on
  `master`** — `src/App.tsx(123,13)` passes `promptId`/`voxPopApiBaseUrl`/etc.
  to `EmbedPrompt`, whose props don't accept them (TS2322). Its README also
  still documents `CORE_API_BASE_URL` and `npm run dev -w @vox-pop/core-api`,
  a service deleted in Stream 4 E2. So the app is real but its state is
  unclear — **audit before scoping**. (Root `npm run typecheck` fails today
  because of this; per-workspace typechecks are clean.)
- **#8 — Enhancements need rewiring.** Video creation (`functions/src/services/
  videoService.ts`, `functions/src/callable/generateVideo.ts`) and sentiment
  analysis, both currently in `functions/`. Whether video becomes a split
  service with Antiphony is **an open product/architecture decision, not yet
  made** — this item is not ready to start. Related: Architecture Drift #1
  below covers the same `functions/` files' adapter-layer drift; the two should
  be resolved together rather than touching those files twice.

---

## Architecture Drift (Code ≠ Theory)

Code that deviates from the documented hexagonal architecture.

### 1. Direct Firebase imports in `functions/` outside the adapter layer (blocked) — `[issue]`

**Scope (narrowed 2026-06-22):** this is now **`functions/`-only**. The architecturally load-bearing layers are clean and stay clean: `packages/core` is Firebase-free (ESLint-banned; the only `firebase` mentions there are comments explaining *why*), and core-api keeps all Firebase wiring in `adapters/outbound/firebase/`. The IVR/Twilio path that used to be in this list is gone — it moved to `apps/telephony/` (see Drift #2 below).

**Files (still drifted, verified 2026-06-22):** `functions/src/utils/storage.ts`, `functions/src/triggers/*` (`organizations.ts`, `prompts.ts`, `replies.ts`), `functions/src/services/*` (`waveformService.ts`, `aiService.ts`, `voiceIsolationService.ts`, `replyEnrichmentDualWrite.ts`, `videoService.ts`), `functions/src/callable/generateVideo.ts`. (`functions/src/admin.ts` is the legitimate Admin SDK init — expected, not drift.)

**Drift:** these hold direct Firebase imports / external-API coupling that should sit behind outbound adapter interfaces. **Blocked** on Task D (service-to-service DI); `functions/` was never adapter-ized. Lowest priority of the open drift items — it's a closed-source tier-2 surface, not on the open-core boundary.

**Tracked in:** `specs/decoupling-migration.md` "Not yet ported" section.

---

### 2. IVR / telephony extracted to `apps/telephony/` — ✅ resolved (2026-06-22)

**Was:** IVR code lived in `functions/src/ivr/*`; the tier-2 data-separation model called for it to become its own deployable.

**Done:** `functions/src/ivr/` is gone (zero `ivr`/`Twilio` references remain in `functions/`). `apps/telephony/` is now a full hexagonal Hono deployable carrying the telephony surface — `adapters/inbound/rest/` (`webhooks-sip`, `call-forwarding`, `phone-lookup`), `lib/` (`ivr-service`, `twilio` adapter, `sms`, `lookup`, `forwarding`, `core-api-client`, `carrier-codes`), and its own `middleware/`, `app.ts`, `apphosting.yaml`, tests. It's in the npm workspaces (`apps/*`).

**Remaining (ops, not drift):** `apps/telephony` exists in code but does **not** yet have its own deployed App Hosting backend — `apphosting:list` shows only `vox-pop`, `vox-pop-prompts`, `vox-pop-core-api`. Provisioning the live backend is a deferred operational step, tracked here so it isn't lost; it's not architecture drift.

---

### 3. Workspace packages consumed via stale built `dist/` (no auto-rebuild) — `[issue]`

**Drift:** `@vox-pop/shared`, `@vox-pop/core`, `@vox-pop/embed-ui`, `@vox-pop/design-tokens` are consumed by downstream workspaces through their **built `dist/`** (their `main`/`types` point at `dist/`), and those `dist/` dirs are gitignored. There is no root `prebuild`/watch wiring, so editing a package's source does **not** update what downstream typechecks/dev see until that package is rebuilt manually (`npm run build -w @vox-pop/<pkg>`).

**Symptoms seen:** a phantom local typecheck error (`onError` missing on `ReplyDotProps`) from a stale `embed-ui/dist` after `onError` was added to source; the Node-25 `tsx` `shared/errors` runtime failure has the same root (resolution landing on a stale/CJS `dist`). CI is unaffected (it builds packages fresh), so these only bite local dev.

**Fix options:** a root `predev`/`pretypecheck` that builds the packages, TS project references / path-mapping to source, or `tsc -b --watch` on the packages during dev. Low urgency; cheap once chosen. A worked-out path-mapping proposal lives at [`specs/drafts/dx-tsconfig-path-mapping.md`](../specs/drafts/dx-tsconfig-path-mapping.md).

---

### 4. Response-envelope standardization on `apps/web` routes — ✅ resolved (2026-06-22)

**Was:** the `{ success, data }` / `{ success: false, error }` envelope was enforced on core-api / telephony / relationships (via `vox-pop/no-success-envelope-extras`) but **not** on `apps/web`'s surviving same-origin auth + AT Protocol routes, which returned ad-hoc shapes (`{ status: 'success' }`, `{ url }`, `{ customToken }`, `{ token }`, `{ status: 'error', message }`). Each ad-hoc shape forces bespoke client unwrap and risks silent field-mismatch bugs (cf. #569).

**Done:**
- The product auth/atproto routes (`authorize`, `authorize-login`, `consume-token`, `publish-prompt`, `auth/session` + `ensureSessionCookie`) now build responses via `jsonData` / `jsonError` (`@vox-pop/web-api/route-envelope`), and their callers unwrap the envelope (`api.postData`, `body.data.*`, `body.error.message`).
- A new **`vox-pop/require-success-envelope`** ESLint rule (complement to `no-success-envelope-extras`) flags any inline non-envelope `.json({ … })` in an `apps/web` route handler; both rules are wired into `apps/web/eslint.config.mjs` for `src/app/api/**/route.{ts,tsx}`. So new routes can't regress.
- **Allowlisted (not the product API):** the dev/test-only routes `auth/dev-login`, `auth/e2e-login`, `seed` (hard-gated to 404 in prod). **No allowlist needed** for external-spec routes like `atproto/client-metadata.json` — the rule only inspects inline object literals, so passing a pre-built variable is the escape hatch.

**Also fixed in the same change:** `atproto/publish-prompt` was found **404ing in production** — it's called via the cross-origin-capable `authenticatedApi` but was absent from the `SAME_ORIGIN_PATHS` carve-out, so it resolved to core-api (which has no such route). Added the apps/web-only atproto cluster to the carve-out.

---

### 5. core-api deploys the MIRROR's *root* `apphosting.yaml` — ✅ resolved (2026-06-22, #654); ⚠️ MOOT since 2026-06-27 (mirror sync retired)

> **Update 2026-06-27:** the `bbthorson/vox-pop-core` mirror + `sync-public-core.yml` are **retired** — the Antiphony open core now lives in the standalone `bbthorson/antiphony` repo. `vox-pop-core-api` is frozen legacy (no longer auto-redeploys) until the Stream 4 migration. The mechanism below no longer runs; kept for history. (The note about this repo's *own* root `apphosting.yaml` configuring the separate `vox-pop` **web** backend still holds.)

**Was:** the `vox-pop-core-api` App Hosting backend is rooted at `/` and deploys the **mirror's root `apphosting.yaml`**. The sync workflow only copied the `apps/core-api/` *subtree*, not the mirror root, which was hand-maintained and silently diverged — so `apps/core-api/apphosting.yaml` (the file CLAUDE.md says to edit) was effectively dead config.

**How it bit us (2026-06-12):** the A6 `ALLOWED_ORIGINS` change (PR #585) went to `apps/core-api/apphosting.yaml` and never took effect; the deployed (mirror-root) allowlist was missing the embed origins, CORS-blocking the embed. Fixed then by hand-editing the mirror root.

**Fix shipped:** `apps/core-api/apphosting.yaml` is now the **single source of truth**. It carries a top-level `rootDirectory: apps/core-api`, making it a complete deployable root config, and the sync workflow regenerates the mirror's root `apphosting.yaml` from it on every sync (`cp` + commit-if-drifted in `.github/workflows/sync-public-core.yml`). Editing `apps/core-api/apphosting.yaml` on private master now propagates to what production runs — no more hand-maintained mirror root. (Verified at cutover: the regenerated root is byte-identical in deployable content to the prior hand-maintained one, so the change was a no-op deploy.) NB the private repo's *own* root `apphosting.yaml` still configures the separate `vox-pop` **web** backend — distinct file, don't confuse them.

---

### 6. `packages/shared` was CJS while core-api is ESM → zod dual-package crash under `tsx` — ✅ resolved (2026-06-23)

**Was:** `apps/core-api` is `"type": "module"` (ESM) but `packages/shared` had no `type` field (→ CJS). Under the `tsx` dev runtime this split the single hoisted `zod` install into **two module instances**: core-api's ESM code (and `@hono/zod-openapi`, which calls `extendZodWithOpenApi`) loaded `zod/index.js` (ESM) and patched `.openapi()` onto that `ZodType` prototype, while `packages/shared`'s CJS source `require`d `zod/index.cjs` (CJS) — a different prototype with no `.openapi()`. So any core-api route calling `.openapi()` on a shared-defined schema (first hit: `ConnectorTypeSchema` in `connectors.ts`) crashed at module load with `TypeError: ConnectorTypeSchema.openapi is not a function`, taking down `npm run dev:stack`'s core-api.

**Why it was latent:** zod shipped CJS-only until **3.25**, which added dual ESM/CJS exports; the lockfile bump to `zod@3.25.76` is what surfaced the pre-existing type mismatch. Vitest was unaffected (Vite dedupes zod to one instance), so the full test suite passed while only `tsx` dev crashed — same class of ESM/CJS-interop issue noted in Drift #3.

**Fix shipped:** `packages/shared` is now `"type": "module"` so tsx/bundlers load its **source** as ESM, unifying the zod instance with core-api. For the **built** `dist/`, the package now emits a **dual ESM/CJS build via `tsup`** (`packages/shared/tsup.config.ts`): `dist/esm/*.js` for ESM `import` and `dist/cjs/*.cjs` for the one runtime consumer that `require()`s it (`functions/`, via `@antiphony/shared`). The explicit `.cjs` extension marks CommonJS, so the original `dist/package.json {"type":"commonjs"}` marker (`scripts/write-cjs-marker.mjs`) was **retired**. `zod` stays `external` so a single instance crosses the boundary. Verified: `functions` `require('@antiphony/shared')` resolves, typecheck/lint/tests stay green, and `@arethetypeswrong/cli` reports no problems across CJS/ESM consumers. (This also cleared the external-publish dual-package gate — see `specs/antiphony.md`.)

**Watch for:** `packages/core` is still CJS (no `type`). It doesn't currently trip this (core-api boots clean), but if a core-defined zod schema ever gets a `.openapi()` call in a core-api route, apply the same `type: module` + CJS-dist-marker treatment.

---

---

## Deferred Migrations

### People enrichment split — `[doc-only]`

**Spec:** `specs/people-enrichment-split.md`

Design is complete. Implementation deliberately deferred until `apps/relationships/` is on the near-term roadmap.

**Trigger:** First request for cross-device person-identity merging or "mark @bob and +1234 as the same person."

---

### Mobile `people` service entirely stubbed — `[doc-only]`

**File:** `apps/mobile/src/services/people.ts`

All four methods (`getPeopleList`, `getPersonReplies`, `getPersonNotes`, `updatePersonNotes`) return empty or no-op. **The architecture decision this was waiting on is now made** ([`specs/future/mobile-app.md`](../specs/future/mobile-app.md) § 3, § 5, § 7): the greenfield rewrite owns contacts/CRM via an op-sqlite local mirror synced against the `apps/relationships/` service (`PersonEnrichmentRecord`), so this stub is superseded by the rewrite rather than patched in place.

---

### AT Proto: blob CID migration incomplete — `[doc-only]`

**File:** `packages/core/services/atproto-lexicon.ts` line 54

`TODO(blob-cid-migration)`: `BlobRef.ref` may transiently hold a Firebase Storage URL instead of a real CID during the `audioUrl → audio: BlobRef` migration. Publisher code in `apps/web` needs to handle this edge case.

---

### AT Proto: profile `rssFeedUrl` not yet wired for publishing — `[doc-only]`

**File:** `packages/core/services/atproto-lexicon.ts` line 109

`TODO(profile-rssfeed)`: `rssFeedUrl` lives on `OrganizationRecord`, not `UserRecord`. The profile-publishing orchestrator (feature 3c below) must load the user's primary org and merge the feed URL before calling `putRecord`.

---

### Phone-OTP flow not shared with mobile — `[doc-only]`

**File:** `apps/mobile/app/login.tsx`

The web phone-OTP duplication between `LoginWidget` and `AuthGate` was resolved by extracting `usePhoneOtpFlow()` + `<PhoneInput>` (`apps/web/src/components/auth/`) and the shared `formatPhone`/`formatPhoneDisplay` helpers (`apps/web/src/lib/phone-format.ts`). Mobile's login was deliberately left out of that pass: it uses `@react-native-firebase/auth` directly (not the web `AuthPort`), and the hook/`PhoneInput`/`CountryCodeSelect`/`OtpInput` are web components RN can't consume. **Future (only if mobile sharing is wanted):** lift the pure `formatPhone`/`formatPhoneDisplay` helpers into a `packages/*` module so both web and mobile can import them — the only realistically shareable piece.

> The `NotificationManager` FCM remount churn (it re-probed support + re-subscribed the foreground `onMessage` listener on every cross-group navigation) was resolved alongside this: the listener setup now lives in a module-scoped, idempotent `ensureForegroundMessageListener` (`apps/web/src/lib/firebase/foreground-messages.ts`), so remounts are no-ops.

---

## Deferred Features

### AT Protocol follow-up (3c) — `[issue]`

> **⚠️ Stale, needs an accuracy pass (flagged 2026-07-16).** This section
> predates Stream 4 and still refers to `/api/v1/atproto/publish-prompt`
> (removed in F7 A2 pt.2), `packages/core` (deleted in E2), and core-api as the
> canonical prompt store (retired). The create-form publish opt-in it implied
> was removed in punch-list #4a. The *intent* below (profile publishing;
> publish-status UI under the Channels IA) may still hold, but every file path
> and route in it must be re-derived against the BFF + Antiphony topology
> before anyone works from it.

Optional polish on the AT Protocol prompt-publishing MVP (PR #509). Reply
publishing is **blocked separately** — deferred until AT Protocol supports
private posts (replies carry private + premium AI output fields, so a public
PDS record would leak them; decided 2026-06-22). Reference:
`specs/4c-atproto-prompts.md`, `docs/roadmap.md` § Phase 4c.

**Scope narrowed 2026-06-22.** Under today's posture the PDS record is a
**non-canonical share artifact** (canonical prompt lives in core-api; responses
happen on Vox Pop via the URL in the post). That makes durable retry overkill,
so **3d and 3e are dropped** (see below). The surviving work is 3c, and it
should land **inside the Channels settings redesign** (`specs/channels.md`),
not as a standalone settings widget — Bluesky publishing is already modeled
there as a first-class **outbound channel** (status pill + enable toggle +
Configure; phasing step 3 promotes it to an `atproto`/`bluesky` connector type).

- **3c — Profile publishing (~3h).** The transformer `profileRecordToLexicon`
  already exists in `packages/core/services/atproto-lexicon.ts`; mechanics
  mirror prompt publishing (restore session → `putRecord` with
  `collection: NSID.Profile, rkey: 'self'`). Add an apps/web orchestrator
  route `/api/v1/atproto/publish-profile` + a `publishProfileToAtproto`
  function in `apps/web/src/lib/atproto/publisher.ts`. Trigger UX: the
  Configure action / toggle under the **Bluesky outbound channel** (Channels
  IA), or auto-publish on profile save when an AT Proto identity is linked.
  (The `rssFeedUrl`-from-primary-org piece is the separate
  `TODO(profile-rssfeed)` above.)
- **Publish-status UI (replaces 3d, ~1–2h).** The real risk from a failed
  publish is a *silent* one — the user believing a prompt reached Bluesky when
  it didn't. Cover it without a queue: persist a small publish state on the
  prompt (`not-published` / `published` (reuse the stored `at://` URI) /
  `failed`), surface it on the prompt and as the Bluesky channel's row status,
  and offer click-to-retry that just re-calls the existing inline
  `/api/v1/atproto/publish-prompt`. Manual retry suffices because the publish
  is user-initiated and failures are either transient (retry later) or terminal
  (token revoked → must reconnect, which a background queue can't fix anyway).

**Dropped 2026-06-22:**

- ~~**3d — Background retry queue.**~~ Disproportionate for a non-canonical
  share artifact, and the Cloud Functions trigger would duplicate the OAuth /
  DPoP session machinery into the closed tier (DPoP-bound tokens can't cross
  the network — the reason publishing lives in apps/web in the first place;
  `specs/4c-atproto-prompts.md` § "Crucial split"). If the posture ever flips
  to **PDS-canonical**, durability returns as something *stronger* than 3d —
  synchronous write-or-fail-the-create semantics — not this bolt-on queue, so
  dropping it now costs nothing toward that future. (PDS-canonical is Phase 5
  AppView + Phase II identity hosting bundled — see `docs/roadmap.md` § Phase 5
  and `specs/drafts/identity-roadmap.md`; not near-term, but the current pieces
  are forward-compatible.)
- ~~**3e — "Publish all my prompts" backfill UX.**~~ Only loss is deliberate
  resharing; the per-prompt manual-retry affordance above already gives a
  lighter version. Revisit only if resharing becomes a product ask.

---

### Passkeys — `[doc-only]`

**Spec:** `specs/drafts/auth-passkeys.md` — design re-derived against the `AuthPort` (passkey sign-in as a `{ method: 'passkey' }` `SignInOptions` variant; registration as a Settings-scoped helper). No code lands until product asks.

---

### Org tier billing reconciliation — `[doc-only]`

New orgs are created with `tier: 'business'` hardcoded (`packages/core/services/organizations.ts` `createOrganization`; schema default also `business` at `packages/shared/types/records.ts` `OrganizationRecordSchema`). This is deliberate — `business` is the entry-level paid org tier in the canonical two-track model (orgs are `business`→`enterprise`; commit `c49f2e7d`). But `POST /api/v1/organizations` is ungated and there is **no Stripe wiring**, so a new org lands at `business` with no `stripeCustomerId`/`subscriptionStatus` — it *looks* paid but isn't. Org `tier` is currently read nowhere that enforces anything (only surfaced read-only in `OrganizationViewSchema`), so the impact today is zero.

**When billing lands:** there's no signal to distinguish orgs that actually paid from orgs that defaulted to `business` at creation. Reconcile then — e.g. treat `business` without an active `subscriptionStatus` as unpaid, or backfill a `free`/grandfathered state. Tie this to the future `apps/billing/` service (`specs/data-separation.md`) and the org-creation gate in `docs/feature-gates.md`.

---

### Upload scanning (ClamAV) — `[doc-only]`

**Spec:** `specs/upload-scanning.md` — Recommended approach documented. Not urgent for beta.

---

### Embed widget carve-out (Phases 2–4) — `[doc-only]`

**Spec:** `specs/drafts/embed-widget-carve-out.md` — Phase 1 shipped (`apps/embed/` + `packages/embed-ui/` exist); Phases 2–4 deferred.

---

### CSP hardening on `apps/core-api` — ✅ resolved (2026-06-22, #656)

A strict API-tier security-headers middleware now runs globally on core-api
(`apps/core-api/src/middleware/security-headers.ts`, wired in `app.ts`): CSP
`default-src 'none'` + `frame-ancestors/base-uri/form-action 'none'`,
`X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, a locked-down
`Permissions-Policy`, and `Cross-Origin-Resource-Policy: cross-origin` (kept
permissive on purpose — core-api is a cross-origin API; CORS still gates
credentialed reads). core-api serves only JSON, so this is far stricter than
apps/web's HTML CSP and was safe to apply without an allowlist.

---

### Loading paradigm shift (SWR-style mutations) — `[doc-only]`

The SSR-heavy read paradigm — used by `(focus)/settings/page.tsx`,
`(dashboard)/dashboard/page.tsx`, `(dashboard)/layout.tsx`, the onboard page,
and the public profile / prompt pages — does an `await serverProxy.*` on
every navigation (cold loads do 1–N round-trips) and a full-layout
`router.refresh()` on every save. Three concrete improvements, deferred —
bigger than one PR:

- Replace `router.refresh()` with granular SWR-style mutations on the changed
  key only.
- Move heavy reads (orgs list, user profile) to client-side `useSWR` with a
  server-passed initial hydration value, so first paint stays warm but
  subsequent navigations hit the cache.
- Optimistic updates on form saves with rollback on failure, removing the
  perceived blocking save.

Only worth doing if cold-load latency becomes a measured pain.

---

### `/api/v1/system/*` surface — ✅ documented (2026-06-23, #657)

**Was:** the internal/system REST surface used by hosted-tier callers had no
spec, no contract, and no OpenAPI coverage — only per-file header comments. The
originally-planned `/api/internal/*` path (concept in the archived
`specs/archive/decoupling-migration.md`) was never built; the surface landed as
`/api/v1/system/*` (system-auth callbacks) instead, and its planned
`POST /api/internal/enrichments/:replyId` enrichment write-back never shipped —
that path still writes direct-to-Firestore (Architecture Drift #1, above).

**Done:** the 9-route surface (system-auth, off the public OpenAPI contract) is
catalogued in **`docs/system-api.md`** — auth mechanism, per-endpoint
request/response shapes, rate limits, and callers.

---

## Open Design Questions — `[doc-only]`

Decisions needed before implementation can start. All entries below are
`[doc-only]` — record the decision here when made; don't open an issue.

| # | Question | Where it lives |
|---|----------|---------------|
| 1 | **Read-path latency** — Two Firestore reads per record (canonical + enrichment). Worth measuring before optimizing. | `specs/data-separation.md` § 13 |
| 2 | **Identity-merge deployable threshold** — When does `apps/relationships/` earn its own service vs. staying in apps/web? | `specs/data-separation.md` § 13 |
| 3 | **Embed widget Phase 2–4** — Snippet generator, OAuth popup, AT Proto sign-in. When do these get prioritized? | `specs/drafts/embed-widget-carve-out.md` |
| 4 | **API gateway** — Programmatic POST access: direct on `apps/core-api` or build `apps/api-gateway/`? | `specs/data-separation.md` § 13 |
| 5 | **Partial enrichment failure** — Serve `partial-with-null` or `500` when a tier-2 enrichment read fails? | `specs/data-separation.md` § 13 |
| 6 | **Auth adapter swap mid-session** — Can the adapter change while a session is live? | `specs/auth-architecture.md` § Future Work |
| 7 | **Route consolidation** — Move `/settings` + `/prompts/new` from the `(focus)` group into `/dashboard/settings` + `/dashboard/prompts/new`? Semantically cleaner, BUT any shift MUST preserve the 2026-06-04 hard auth boundary (heavy Firebase SDK off anonymous routes) — see [Recorded decisions](#recorded-decisions) below. Don't move `/onboard` (it's a pre-auth route). | this doc + `docs/README.md` § Intentional decisions |
| 8 | **Schema distribution + model-ownership enforcement** — How should the canonical data model reach each consumer, and how do we enforce that only core-api authors it? See the detail block below. | this doc; `specs/decoupling-migration.md`; `specs/data-separation.md` |

> **#8 detail — Schema distribution: shared package vs generated-from-OpenAPI.**
> The runtime split is already done (Phase 4a: `apps/web` is a pure HTTP client
> and cannot write canonical data) and schema *authorship* is already
> effectively core-owned — `apps/web` consumes `@vox-pop/shared` almost entirely
> as **type-only View imports** and never defines `*RecordSchema` or the request
> `api-codecs`. The open decisions are about **enforcement** and **distribution
> channel**, not runtime separation:
>
> - **Distribution (a) — shared workspace package (today).** Consumers import
>   `packages/shared` at compile time. Ergonomic, zero overhead, but couples the
>   consumer to the monorepo. Right for `apps/web`/`mobile`/`functions` *while
>   they live in this repo*.
> - **Distribution (b) — published OpenAPI contract.** Consumers generate a
>   client/types from `apps/core-api/openapi.json` — how a third-party app
>   (and the "apps/web is an example app on the open core" positioning, #595)
>   would consume it. The true "completely separate" end-state; cost is a codegen
>   pipeline + loss of direct View-type ergonomics.
> - **Enforcement gap.** `packages/shared` is a monorepo workspace shared by
>   core-api, web, mobile, and functions, so "a client edits the canonical model"
>   is prevented today by **convention** (commit shared changes on master), not a
>   wall.
>
> **Leaning (not yet decided):** keep (a) for in-repo consumers; treat
> `openapi.json` as the versioned contract at the repo boundary (external clients,
> and any consumer once extracted); add a `CODEOWNERS`/lint guardrail on
> `packages/shared/types/records.ts` + `api-codecs.ts` so canonical-model changes
> require core review. Lock + version the model pre-beta. Revisit full
> generated-client decoupling for `apps/web` only if/when it leaves the monorepo.
>
> **Execution in flight — `vox-pop-core/specs/plan-a-core-api-contract.md` (Plan
> A).** That plan operationalizes this ODQ: A6 (dependency-direction lint —
> `packages/core`/`shared` must not import `apps/*`) is the enforcement half, and
> A5 (committed public-surface snapshot + CI diff guard) locks *which* endpoints
> are public. Note A5 guards surface **shape** (path+method), not field-level
> contract drift (e.g. the `maxLength 100→80` the `openapi.json` regen fixed) —
> that field-level versioning is Plan D (versioned `@vox-pop/shared`). A1–A7 are
> private-repo work (`apps/core-api` routes + CI).

### Recorded decisions

- **Keep the `(focus)` route group (2026-06-04).** Investigated whether `(focus)` (`/prompts/new`, `/settings`, `/onboard`) hurts navigation performance. It does **not**: the persistent `AppLayout` shell stays mounted across dashboard ↔ focus nav, and the React Query cache + auth state survive (QueryClient lives at the root in `ClientProviders`; the Firebase adapter is a module singleton, so the per-group `AuthenticatedProviders` remount doesn't reset auth). The group exists deliberately to fix an auth-boundary mismatch (PR #397 — sheet overlays sat above the Firebase auth boundary) and to keep the Firebase SDK off anonymous routes. Only side cost is the `NotificationManager` FCM re-registration noted above. **Verdict: no structural change.**

---

## Resolved in the 2026-06-02 pass

Cleared from this registry (kept here briefly so they aren't re-investigated):

- **Auth Phase C (27-consumer `useAuth()` migration)** — done. 0 active
  `useAuth()` consumers; all on the `AuthPort` hooks. `FirebaseAuthProvider`
  removed.
- **Magic-link auth path removal** — done. No `sendMagicLink` /
  `signInWithMagicLink` / `isSignInWithEmailLink` anywhere; phone-OTP only.
- **In-process `serverProxy` calls → HTTP** — done. `server-proxy-inprocess.ts`
  deleted; every method is HTTP-bound (PR #411). The oembed route, public RSS
  feed, and org-prompts route all go through `httpImpl`.
- **`data-model.md` § AI Enrichment** — fixed to describe AI fields at
  `enrichments/replies/items/{id}` (Stage 4b-ii), not on `ReplyRecord`.
- **`auth-architecture.md` § reCAPTCHA / legacy provider** — reconciled to the
  finished state (all phone surfaces on the port; provider retired).
- **`docs/roadmap.md` § Future Features** — Gemini AI + Consumer Voicemail
  marked partially-shipped rather than purely speculative.
- **`signed-url-migration.md`** — obsolete original Phase 1/2/3 plan trimmed
  to a git-history pointer.
- **CLAUDE.md navigation gaps** — `auth-finalization-plan.md` (now deleted) and
  `post-roadmap-followups.md` (now folded here) nav entries cleaned up.

### Retired plan docs (deleted this pass; in git history)

- `specs/drafts/auth-finalization-plan.md` — auth workstream complete; end
  state lives in `specs/auth-architecture.md`.
- `specs/drafts/post-roadmap-followups.md` — May-2026 handoff; everything
  shipped except AT Proto 3c–3e and the loading-paradigm shift, both folded
  into this doc above.
- `specs/drafts/apps-web-service-shim-retirement.md` — superseded by
  `specs/data-separation.md`; its lone open items (3 in-process shims) are
  themselves resolved.
- `specs/drafts/post-cleanup-docs-pass.md` — the #378–#383 surface-cleanup
  doc pass it scheduled has shipped (`docs/API.md` reflects it).

### Moved

- `specs/client-caller-split.md` → `docs/decisions/client-caller-split.md`
  (historical decision record; Option B, 2026-04-26).

---

## Resolved in the 2026-06-02 (pass 2)

- **`fcm-token-store.ts` moved to outbound adapter layer** — moved from
  `apps/core-api/src/lib/` to `apps/core-api/src/adapters/outbound/firebase/`;
  import in `notifications.ts` and its test updated.
- **Pino logger injected into `packages/core` services** — `Logger` interface
  added at `packages/core/ports/logger.ts`; `UserService`, `PromptService`,
  `ReplyService`, `FeedService`, `RssService` all accept an optional `Logger`
  (default: `defaultLogger` / console). `core-services-firebase.ts` passes the
  pino instance to the four binding-layer-constructed services.
- **`as any` casts removed from 3 test files** — `resolve.test.ts`,
  `use-dashboard-data.test.ts`, and `triggers.test.ts` all migrated to
  `as unknown as T` / `vi.mocked()` patterns.
- **`getUserRecordByUid` implemented** — `notYetPorted` stub replaced with a
  real Firestore + `UserRecordSchema.safeParse` implementation in
  `users-dependencies.ts`. The `notYetPorted` helper removed (no remaining
  callers).
- **PR-F3b stage 5 verified complete** — `system-bluesky-identity.ts` has no
  `firebase-admin` import; `apps/web/src/app/api/v1/atproto/callback/route.ts`
  already routes writes through the system endpoint. The drift entry was stale.

---

## Resolved in the 2026-06-02 (pass 3)

- **AT Proto login — Phase I shipped (PR #552)** — Creators can now sign in
  with their Bluesky identity (`@handle.bsky.social`) via AT Proto OAuth.
  New users auto-derive a Vox Pop handle from their Bluesky handle and land
  directly in the dashboard. Existing users who had previously connected
  Bluesky are found by DID. Identity stays Firebase-backed (custom token
  bridge). SMS/phone OTP continues unchanged.
  Key files: `apps/core-api/…/system-atproto-signin.ts`,
  `apps/web/…/authorize-login/`, `apps/web/…/consume-token/`,
  `apps/web/…/complete-atproto-login/`, `packages/core/ports/auth-port.ts`
  (`did-oauth` variants), `apps/web/…/firebase-adapter.ts`.

---

## Resolved in the 2026-06-05 pass (pass 4)

- **Panel search / filter is shipped, not stubbed (PR #568)** — the old
  "Panel search / filter UI stubbed" entry was stale. All three dashboard
  panels have working search + filter/sort: Replies has **server-side** search
  (`useReplySearch` → `GET /api/v1/replies/search`) plus a View filter; People
  and Performance have client-side search + sort over the already-loaded list.
  `PanelControls.tsx` is the shared container for those wired inputs (the
  `TODO(search-filter-rework)` landmark was removed). PR #568 additionally
  fixed a cold-load auth-readiness race in `useReplySearch` (firing before
  sign-in → spurious 401 / "No matches").
- **Dashboard data hooks unified on one auth-gated query layer** — all four
  dashboard data hooks (`use-reply-feed`, `use-reply-search`, `use-dashboard-data`,
  `PeoplePageClient`) now go through shared `useAuthedQuery` /
  `useAuthedInfiniteQuery` wrappers (`apps/web/src/hooks/use-authed-query.ts`):
  identical transport (`authenticatedApi.getData`), the `signed-in` auth gate +
  hydrating-aware loading on every tab (closing the cold-load 401 race the
  `useReplyFeed` follow-up tracked), and consistent envelope unwrap. Also fixed a
  latent bug where `use-dashboard-data` read `res.replies` (the endpoint returns
  `{ data }`), silently yielding `undefined`. Backend auth posture was audited and
  already correct (every primary endpoint `requireAuth()` + viewer-scoped). Search
  strategy (Replies server / People+Performance in-memory) intentionally unchanged.
- **One-command local dev stack (PR #568)** — `npm run dev:stack` boots
  emulators + core-api + web + seed; `npm run doctor` preflights Node 22 /
  Java / ports. The old `dev:full`/`dev:emulators` scripts predated the
  core-api split and never started core-api. Runbook: `docs/local-dev.md`.
  Also fixed: the dev seed wrote reply transcriptions to the canonical
  `ReplyRecord` (silently stripped on read post-Stage-4) instead of
  `enrichments/replies/items/{id}`, so local reply search matched nothing.
