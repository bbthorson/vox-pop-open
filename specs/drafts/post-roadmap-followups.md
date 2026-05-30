# Post-roadmap follow-ups (May 2026)

Handoff doc — picks up after the merge of the May 2026 roadmap series (Stage 4 AI-enrichment cleanup + OpenAPI generation + AT Protocol MVP). Self-contained so a fresh session can act on it cold.

## What just shipped

| PR | Summary | Status |
|---|---|---|
| `#503` | AI-enrichment Stage 4b-ii — canonical schema strip + split-write helper | Merged + migration script run in prod |
| `#504` | OpenAPI sub-PR 1 — `/users/*` instrumented | Merged |
| `#505` | OpenAPI sub-PR 2 — `/prompts/*` instrumented | Merged |
| `#506` | OpenAPI sub-PR 3 — `/replies/*` instrumented | Merged |
| `#507` | OpenAPI sub-PR 4 — `/auth` (atproto/disconnect) + info description | Merged |
| `#508` | Sync workflow fix — bridge unrelated histories for `lexicons/` | Merged (effect pending — see #1 below) |
| `vox-pop-core#3` | Scalar docs-site embed at `/api/reference` | Merged |
| `vox-pop-core#4` | Vite types conflict in `apps/embed` | Merged |
| `#509` | AT Protocol prompt publishing MVP | Merged |

`apps/core-api/openapi.json` ships 27 paths covering `/users`, `/prompts`, `/replies`, `/auth`. The public docs site at `docs.phonicfactory.com` will render the live reference once the sync workflow delivers the spec to the public repo.

## Items to pick up

### 1. Verify sync workflow + deploy docs site (low effort, unblocks downstream)

**Why:** `#508` fixed the lexicons "unrelated histories" failure, but the fix hasn't actually run yet — the sync trigger filter watches `apps/core-api/**`, `packages/core/**`, etc., not `.github/workflows/**` or `scripts/**`. So #508's own merge didn't kick a sync. The next push to private master that touches a synced path will. Until then, `bbthorson/vox-pop-core/apps/core-api/openapi.json` is stale and the deployed docs site can't render the current spec.

**Two paths:**
- **Wait** — any future PR touching `apps/core-api/`, `packages/core/`, `packages/shared/`, `apps/embed/`, `packages/design-tokens/`, `packages/embed-ui/`, or `lexicons/` will trigger sync. The lexicons bridge fires once, future syncs see a common ancestor.
- **Force it now** — from the private repo:
  ```bash
  ./scripts/sync-public-core.sh
  ```
  Then deploy the docs site:
  ```bash
  cd /Users/brad-htd/Code/personal/vox-pop-core/docs && npm run deploy
  ```

**Acceptance:** `https://docs.phonicfactory.com/api/reference/` renders the 27-path Scalar view with the Auth/Envelope intro in `info.description`.

### 2. AT Protocol MVP — production smoke test (medium effort, blocks future AT Proto work)

**Pre-flight (must do before testing in prod):**
- Add `SESSION_ENCRYPTION_KEY` to apps/web's Secret Manager (and to `apps/web/apphosting.yaml` env block) — without it, the publish flow 500s on every call. Any non-empty string works; `openssl rand -hex 32` is fine.
- Rotation policy: setting a new value invalidates all existing sessions. Users see "session expired" and re-link from Settings. That's the designed failure mode.

**Smoke test:**
1. Connect Bluesky in `/settings` (existing flow).
2. Create a new prompt with the **Publish to AT Protocol** checkbox checked.
3. Wait ~2 seconds for the publish toast.
4. Verify the record on the user's PDS:
   ```bash
   curl "https://<your-pds-host>/xrpc/com.atproto.repo.listRecords?repo=<your-did>&collection=com.voxpop.audio.prompt"
   ```
   Should return the prompt with its audio CID, title, description.
5. Negative test: disconnect Bluesky → create another prompt with the checkbox checked → expect a 409 warning toast ("No AT Protocol identity linked"), prompt still saves.

### 3. AT Protocol follow-ups (deferred from #509, in priority order)

**3a. Persist `atprotoUri` back to the PromptRecord** — **DONE**
- Shipped: `PATCH /api/v1/prompts/{promptId}/atproto-uri` in core-api (narrow-scope variant, mirrors `/status`). Service method `setPromptAtprotoUri` on `PromptService`. 6 new tests in `prompts.test.ts`. Spec regenerated (28 paths).
- Orchestrator wired: `apps/web/src/app/api/v1/atproto/publish-prompt/route.ts` now best-effort PATCHes after a successful publish. PATCH failures log a warn and still return 200 — the PDS-side publish is the authoritative success signal, so we don't gate the response on the local persist.

**3b. Disconnect UI in Settings** — **DONE (already shipped pre-doc)**
- Verified existing implementation: handler at `SettingsForm.tsx:196` calls `authenticatedApi.postData('/atproto/disconnect', undefined)`; Disconnect button at `SettingsForm.tsx:797` renders next to the connected-handle display. Doc was outdated when written — the wiring landed earlier in PR `4e937a48` (initial AT Proto OAuth integration).

**3c. Profile publishing** (medium, ~3 hours)
- The transformer `profileRecordToLexicon` already exists in `packages/core/services/atproto-lexicon.ts`. The mechanics mirror prompt publishing exactly — restore session, `putRecord` with `collection: NSID.Profile, rkey: 'self'`.
- Trigger UX: a "Publish profile" toggle in Settings → Connections, OR auto-publish on profile save when an AT Proto identity is linked.
- Add an apps/web orchestrator route `/api/v1/atproto/publish-profile` and a `publishProfileToAtproto` function in `apps/web/src/lib/atproto/publisher.ts`.
- Note: the existing transformer has a TODO about loading `rssFeedUrl` from the user's primary org — that's a separate enhancement, not blocking.

**3d. Background retry queue** (medium, ~4 hours)
- Inline publishing in #509 succeeds locally on PDS failure but doesn't retry. For a more durable flow, write failed publishes to a Firestore collection `pending_atproto_publishes/{id} → { promptId, uid, did, attemptCount, lastError, nextAttemptAt }`.
- Add a Cloud Functions trigger in `functions/src/triggers/` that watches this collection and retries with exponential backoff. Cap retries at 5 attempts over ~24 hours.
- Surface in `apps/web/src/lib/atproto/publisher.ts`: on PDS failure, write to the queue instead of throwing.

**3e. Backfill UX in Settings** (medium, ~2 hours)
- Settings page button: "Publish all my prompts to AT Protocol". Lists all the user's live prompts, calls `/api/v1/atproto/publish-prompt` for each (rate-limited client-side — one every ~3 seconds to avoid hammering the PDS).
- Track progress via a counter + cancel button. On retries this writes to the queue from 3d if it exists; otherwise inline.

### 4. Bugs from the user's backlog

Enumerated 2026-05-29:

- **Bug 1** — **DONE (PR #515).** Unauthenticated reply on public prompt pages threw "Authentication not ready" (from `AuthGate.tsx:98`). Root cause: reCAPTCHA preload in `EditorialPublicPrompt`'s `useEffect` is async; fast users — and the embed-redirect handoff (which opens the auth sheet immediately on `?pending=<id>` mount) — could click "Send verification code" before `recaptchaRef.current` was set. Fix: extracted `initRecaptchaVerifier` into `lib/auth/recaptcha-init.ts`, used as a lazy fallback inside `AuthGate.handleDial` so the preload is now an optimization rather than a requirement. Also improved the error message when verifier creation actually fails (domain misconfigured, etc.).
- **Bug 2** — **DONE (PR #515).** Authenticated reply on public prompt pages: tapping Send did nothing visible. Root cause: `ReplyDot.submitReply` had a silent `if (!audioBlob) return` and awaited `getToken(true)` BEFORE flipping to the `sending` phase — so a slow token refresh OR a thrown refresh OR a missing-blob race all left the user staring at the same `review` UI with no feedback. Fix in `packages/embed-ui/src/components/ReplyDot.tsx`: flip to `sending` immediately on click, convert silent returns to visible errors, wrap `getToken(true)` in `.catch(() => null)` so a thrown refresh surfaces as "Session expired. Please sign in again." instead of an unhandled rejection.
- **Bug 3** — **DONE (this PR).** Clicking Publish on `/prompts/new` triggered the native "Leave this page?" dialog and silently lost the prompt. Root cause: the "Submit & Fly" pattern called `router.push('/dashboard')` *before* the upload + POST. The `(focus)` → `(dashboard)` route-group transition fell back to a hard navigation in the user's environment, and the form's `beforeunload` listener (firing because `audioBlob`/`title`/`description` were still in state) threw the dialog. If the user dismissed it, the in-flight upload was interrupted. Fixed by rewriting to save-first: await upload + POST inline, navigate ONLY on success, keep the form mounted on failure so the user can retry without re-recording. Added regression tests pinning the ordering invariants. Also added `isSubmitting`-gated short-circuit in the `beforeunload` listener as belt-and-suspenders defense.
- **Bug 4** — **DONE (PR #518).** Listen + Record buttons too small on `/prompts/new` and public prompt pages. Pure className tweaks: ListenDot Play 48→64px; ReplyDot primary actions unified at 80px across idle/recording/review-send phases; RecordingContent (new-prompt page) idle 80→96px with the recording/review-play primary at 80px; secondary buttons (review play preview / discard / re-record) bumped 40→48px. Play-icon `ml-*` offsets scaled with the icon size in a follow-up commit on the same PR (per Gemini review: 64px Play wants `ml-2`, 32px wants `ml-1` — Lucide's Play triangle has its visual centroid offset right of its bbox center by ~icon/6).

### 4a. Loading paradigm follow-up (raised alongside Bug 3)

The save-first fix for Bug 3 inverted the ordering on `/prompts/new`. The user observed that the broader SSR-heavy paradigm — used by `(focus)/settings/page.tsx`, `(dashboard)/dashboard/page.tsx`, `(dashboard)/layout.tsx`, the onboard page, and the public profile / prompt pages — has a related shape: every navigation triggers `await serverProxy.…` calls server-side; every save triggers `router.refresh()` which re-fetches the whole layout's data. Cold loads do 1–N round-trips; saves do another full refresh.

**Candidates for a future paradigm shift** (deferred — bigger than one PR):
- Replace `router.refresh()` with granular SWR-style mutations on the changed key only.
- Move heavy reads (orgs list, user profile) to client-side `useSWR` with a server-passed initial hydration value, so first paint is still warm but subsequent navigations hit the cache.
- Optimistic updates on form saves with rollback on failure, removing the perceived blocking save.

Not in scope for any one bug; flagged here so it doesn't get lost.

### 5. Other deferred specs (informational — pick if priorities allow)

- **`specs/upload-scanning.md`** — ClamAV scanning for audio uploads. Not urgent for beta.
- **`specs/people-enrichment-split.md`** — Deferred until `apps/identity/` tier-2 service extraction.
- **`specs/drafts/auth-passkeys.md`** — Passkey support; medium effort, no current blocker.
- **`specs/drafts/apps-web-service-shim-retirement.md`** — Dead-code sweep of remaining apps/web shims.

## Sequencing recommendation

For a single fresh session, the highest-leverage order:

1. ~~**Run the manual sync + deploy docs**~~ — **done** (docs site live with 28-path spec).
2. ~~**Set `SESSION_ENCRYPTION_KEY` in prod + smoke-test AT Proto publish**~~ — **done** (PR #512; smoke tested).
3. ~~**3a (persist atprotoUri) + 3b (disconnect UI)**~~ — **done** (3a in #513; 3b was already shipped).
4. **Bug list** — All four bugs done. Bug 3 in #514, Bugs 1+2 in #515, Bug 4 in #518.
5. **3c–3e** — only if there's appetite for more AT Proto polish before pivoting elsewhere.
6. **4a (loading paradigm shift)** — speculative; only if cold-load latency becomes a measured pain.

## Useful context for the fresh session

- **Project layout:** Hono `apps/core-api` (open-core) + Next.js `apps/web` (hosted). Recent work moved nearly all `/api/v1/*` to core-api; `apps/web` is a pure HTTP client of core-api except for AT Proto OAuth (origin-coupled).
- **Sync mechanism:** private repo `bbthorson/vox-pop` master → public mirror `bbthorson/vox-pop-core` via `.github/workflows/sync-public-core.yml`. Subtrees: `apps/core-api`, `apps/embed`, `packages/core`, `packages/shared`, `packages/design-tokens`, `packages/embed-ui`, `lexicons`.
- **OpenAPI scope:** only `/users`, `/prompts`, `/replies`, `/auth` are in the public spec by design (per `specs/drafts/openapi-generation.md` § 3). Transport/utility routes (`/audio`, `/resolve`, `/rss`, system endpoints) stay plain Hono and are intentionally out.
- **Memory files** worth glancing at in a fresh session:
  - `project_open_core_cleanup.md` — context for the surface-reshape that preceded this work.
  - `feedback_ship_paid_features_ungated.md` — paid-feature gating policy.
  - `feedback_solo_user_rollout_style.md` — flip-and-debug vs. staged rollouts.
