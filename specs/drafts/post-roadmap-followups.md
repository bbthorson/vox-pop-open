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

**3a. Persist `atprotoUri` back to the PromptRecord** (small, ~1 hour)
- Currently the publisher returns the `at://` URI but apps/web doesn't store it. `PromptRecord.atprotoUri?: string` already exists on the schema.
- Need a small core-api endpoint to set it. Options:
  - **(recommended)** Add `PATCH /api/v1/prompts/{promptId}/atproto-uri` (mirror the existing `/status` patch shape — same auth, same ownership check, narrow scope so the field can't be misused).
  - Add a general-purpose `PATCH /api/v1/prompts/{promptId}` accepting partial fields. Wider blast radius; defer to a separate refactor.
- After the endpoint exists: in `apps/web/src/app/api/v1/atproto/publish-prompt/route.ts`, after `publishPromptToAtproto` returns the URI, PATCH it onto the prompt before returning the success envelope.

**3b. Disconnect UI in Settings** (small, ~30 minutes)
- `POST /api/v1/atproto/disconnect` (core-api) already exists but `apps/web/src/components/features/user/SettingsForm.tsx` has no button calling it. Users currently can't unlink their Bluesky identity once connected.
- Add a "Disconnect" button next to the connected-handle display (the `atprotoConnected && initialData.bluesky?.handle` branch around line 791). On click, POST to `/api/v1/atproto/disconnect`, then refresh the form data.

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

### 4. Bugs from the user's backlog (the original ask at the start of this session)

The user mentioned having "a number of bugs to work on" at the start. They didn't enumerate them. **In a fresh session, ask the user to list the bugs they want to tackle.**

### 5. Other deferred specs (informational — pick if priorities allow)

- **`specs/upload-scanning.md`** — ClamAV scanning for audio uploads. Not urgent for beta.
- **`specs/people-enrichment-split.md`** — Deferred until `apps/identity/` tier-2 service extraction.
- **`specs/drafts/auth-passkeys.md`** — Passkey support; medium effort, no current blocker.
- **`specs/drafts/apps-web-service-shim-retirement.md`** — Dead-code sweep of remaining apps/web shims.

## Sequencing recommendation

For a single fresh session, the highest-leverage order:

1. **Run the manual sync + deploy docs** (15 min) — gets the public docs site live with the live API reference. Unblocks any onboarding work.
2. **Set `SESSION_ENCRYPTION_KEY` in prod + smoke-test AT Proto publish** (30 min) — confirms the MVP works end-to-end.
3. **3a (persist atprotoUri) + 3b (disconnect UI)** (2 hours together) — small, completes the AT Proto user-facing surface.
4. **Bug list** — ask the user.
5. **3c–3e** — only if there's appetite for more AT Proto polish before pivoting elsewhere.

## Useful context for the fresh session

- **Project layout:** Hono `apps/core-api` (open-core) + Next.js `apps/web` (hosted). Recent work moved nearly all `/api/v1/*` to core-api; `apps/web` is a pure HTTP client of core-api except for AT Proto OAuth (origin-coupled).
- **Sync mechanism:** private repo `bbthorson/vox-pop` master → public mirror `bbthorson/vox-pop-core` via `.github/workflows/sync-public-core.yml`. Subtrees: `apps/core-api`, `apps/embed`, `packages/core`, `packages/shared`, `packages/design-tokens`, `packages/embed-ui`, `lexicons`.
- **OpenAPI scope:** only `/users`, `/prompts`, `/replies`, `/auth` are in the public spec by design (per `specs/drafts/openapi-generation.md` § 3). Transport/utility routes (`/audio`, `/resolve`, `/rss`, system endpoints) stay plain Hono and are intentionally out.
- **Memory files** worth glancing at in a fresh session:
  - `project_open_core_cleanup.md` — context for the surface-reshape that preceded this work.
  - `feedback_ship_paid_features_ungated.md` — paid-feature gating policy.
  - `feedback_solo_user_rollout_style.md` — flip-and-debug vs. staged rollouts.
