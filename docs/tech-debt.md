# Tech Debt and Architecture Drift

Living registry of code-theory drift, deferred migrations, and open design
questions. **This is the single source of truth for "what's left."** Update
it when items are resolved or newly discovered.

_Last updated: 2026-06-02_

> **2026-06-02 finalization pass.** The auth/identity migration is **complete
> end-to-end** (typed `AuthPort` + adapters; all consumers on
> `useAuthState`/`useAuthAdapter`/`useAuthenticatedApi`; legacy
> `FirebaseAuthProvider` + `useAuth()` removed; magic link dropped). Its
> workplan docs were retired and several drift entries below were cleared —
> see [Resolved in this pass](#resolved-in-the-2026-06-02-pass) at the bottom.

---

## Architecture Drift (Code ≠ Theory)

Code that deviates from the documented hexagonal architecture.

### 1. FCM token store in the wrong layer

**File:** `apps/core-api/src/lib/fcm-token-store.ts`

**Rule:** All Firebase-specific code lives in `apps/core-api/src/adapters/outbound/firebase/`.

**Drift:** `fcm-token-store.ts` imports `firebase-admin/firestore` directly and sits in `lib/`. The `notifications.ts` route handler calls it directly — no port, no service, no `CoreServices` indirection. The file's own comment at line 17 acknowledges this and defers a proper service abstraction.

**Fix:** Move file to `apps/core-api/src/adapters/outbound/firebase/`. No port or domain service needed at current scope.

---

### 2. Direct Firebase imports in `functions/` outside the adapter layer (blocked)

**Files:** `functions/src/utils/storage.ts`, `functions/src/triggers/*` (e.g. `organizations.ts`, `replies.ts`), `functions/src/services/*` (`waveformService.ts`, `aiService.ts`, `voiceIsolationService.ts`, `replyEnrichmentDualWrite.ts`, `videoService.ts`), and the IVR/Twilio adapters under `functions/src/ivr/*`.

**Drift:** These hold direct Firebase imports or external-API coupling that should sit behind outbound adapter interfaces. Blocked on Task D (service-to-service DI) or considered out of scope for core-api.

**Tracked in:** `specs/decoupling-migration.md` "Not yet ported" section.

---

### 3. IVR / telephony not yet extracted to `apps/telephony/`

**Drift:** IVR code still lives in `functions/src/ivr/*`. The tier-2 data-separation model calls for it to become its own deployable.

**Tracked in:** `specs/data-separation.md` § 5.

---

### 4. `console.*` logging in `packages/core/services/`

**Rule:** `packages/core` services must have no Firebase imports and should receive a logger dependency — pino is used in `apps/core-api`.

**Files:** `services/users.ts`, `services/prompts.ts`, `services/rss.ts`, `services/feeds.ts`, `services/replies.ts`

**Drift:** These services call `console.error` / `console.warn` directly instead of using an injected logger. Any structured log context (request ID, etc.) is lost.

**Fix:** Accept a `Logger` dependency via constructor or parameter injection; pass the pino instance from the binding layer.

---

### 5. `as any` casts in test files

**Rule:** No raw casts (`as any`). Use proper test doubles or `as unknown as T` with a comment.

**Files (test-only):**
- `apps/core-api/src/adapters/inbound/rest/resolve.test.ts` lines 66, 87
- `apps/web/src/hooks/use-dashboard-data.test.ts` lines 46, 51
- `functions/src/triggers.test.ts` lines 124, 129, 163, 234

**Note:** `as unknown as T` in fixture construction across other test files is the accepted pattern and does not need fixing.

---

### 6. One `notYetPorted` stub still throwing in core-api outbound adapters

**File:** `apps/core-api/src/adapters/outbound/firebase/users-dependencies.ts` (~line 228) — `getUserRecordByUid` throws `notYetPorted`.

**Context:** An intentional staging stub. The organizations-write and reply-write stubs that previously sat alongside it (Batch A4/A5) have since been implemented; this is the last one. Document here so the batch can be tracked to completion.

---

### 7. Last `firebase-admin` import in `apps/core-api` pending removal (PR-F3b stage 5)

**File:** `apps/core-api/src/adapters/inbound/rest/system-bluesky-identity.ts`

**Drift:** A comment (~line 21) marks this as "the last production `firebase-admin` user in apps/web" deferred to PR-F3b stage 5. The route itself reaches Firebase via `userService`; the residual direct dependency is what's flagged for removal. Not yet done.

---

## Deferred Migrations

### People enrichment split

**Spec:** `specs/people-enrichment-split.md`

Design is complete. Implementation deliberately deferred until `apps/identity/` is on the near-term roadmap.

**Trigger:** First request for cross-device person-identity merging or "mark @bob and +1234 as the same person."

---

### Mobile `people` service entirely stubbed

**File:** `apps/mobile/src/services/people.ts`

All four methods (`getPeopleList`, `getPersonReplies`, `getPersonNotes`, `updatePersonNotes`) return empty or no-op. Awaiting mobile rewrite architecture decision on data source.

---

### AT Proto: blob CID migration incomplete

**File:** `packages/core/services/atproto-lexicon.ts` line 54

`TODO(blob-cid-migration)`: `BlobRef.ref` may transiently hold a Firebase Storage URL instead of a real CID during the `audioUrl → audio: BlobRef` migration. Publisher code in `apps/web` needs to handle this edge case.

---

### AT Proto: profile `rssFeedUrl` not yet wired for publishing

**File:** `packages/core/services/atproto-lexicon.ts` line 109

`TODO(profile-rssfeed)`: `rssFeedUrl` lives on `OrganizationRecord`, not `UserRecord`. The profile-publishing orchestrator (feature 3c below) must load the user's primary org and merge the feed URL before calling `putRecord`.

---

### Panel search / filter UI stubbed

**File:** `apps/web/src/components/layout/PanelControls.tsx` line 4

`TODO(search-filter-rework)`: Panel-level search inputs have no wiring. Replies has no search at all; People's appbar-driven filtering was removed during header unification. Noted as a single co-designed pass once a filter/sort model is decided.

---

## Deferred Features

### AT Protocol follow-ups (3c–3e)

Optional polish on the AT Protocol prompt-publishing MVP (PR #509). Reply
publishing is **blocked separately** — deferred until a public-projection
lexicon exists, else it would leak premium AI output fields. Reference:
`specs/4c-atproto-prompts.md`, `docs/roadmap.md` § Phase 4c.

- **3c — Profile publishing (~3h).** The transformer `profileRecordToLexicon`
  already exists in `packages/core/services/atproto-lexicon.ts`; mechanics
  mirror prompt publishing (restore session → `putRecord` with
  `collection: NSID.Profile, rkey: 'self'`). Add an apps/web orchestrator
  route `/api/v1/atproto/publish-profile` + a `publishProfileToAtproto`
  function in `apps/web/src/lib/atproto/publisher.ts`. Trigger UX: a "Publish
  profile" toggle in Settings → Connections, or auto-publish on profile save
  when an AT Proto identity is linked. (The `rssFeedUrl`-from-primary-org
  piece is the separate `TODO(profile-rssfeed)` above.)
- **3d — Background retry queue (~4h).** Inline publishing succeeds locally
  on PDS failure but doesn't retry. Write failed publishes to a Firestore
  collection `pending_atproto_publishes/{id}` →
  `{ promptId, uid, did, attemptCount, lastError, nextAttemptAt }`. Add a
  Cloud Functions trigger in `functions/src/triggers/` that watches it and
  retries with exponential backoff, capped at 5 attempts over ~24h. In
  `apps/web/src/lib/atproto/publisher.ts`, write to the queue on PDS failure
  instead of throwing.
- **3e — "Publish all my prompts" backfill UX (~2h).** A Settings button that
  lists the user's live prompts and calls `/api/v1/atproto/publish-prompt`
  for each, rate-limited client-side (~one every 3s to avoid hammering the
  PDS). Progress counter + cancel button. On retry, uses the 3d queue if it
  exists; otherwise inline.

---

### Passkeys

**Spec:** `specs/drafts/auth-passkeys.md` — design re-derived against the `AuthPort` (passkey sign-in as a `{ method: 'passkey' }` `SignInOptions` variant; registration as a Settings-scoped helper). No code lands until product asks.

---

### Upload scanning (ClamAV)

**Spec:** `specs/upload-scanning.md` — Recommended approach documented. Not urgent for beta.

---

### Embed widget carve-out (Phases 2–4)

**Spec:** `specs/drafts/embed-widget-carve-out.md` — Phase 1 likely done; Phases 2–4 deferred.

---

### CSP hardening on `apps/core-api`

A narrower CSP for the API tier is noted as a post-4a follow-up in `specs/architecture.md` line 68.

---

### Loading paradigm shift (SWR-style mutations)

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

### `/api/internal/*` surface undocumented

The internal REST surface used by hosted-tier services (e.g., `POST /api/internal/enrichments/:replyId`) is defined as a concept in `specs/decoupling-migration.md` lines 92–100 but has no spec, no contract, and no OpenAPI coverage.

---

## Open Design Questions

Decisions needed before implementation can start.

| # | Question | Where it lives |
|---|----------|---------------|
| 1 | **Read-path latency** — Two Firestore reads per record (canonical + enrichment). Worth measuring before optimizing. | `specs/data-separation.md` § 13 |
| 2 | **Identity-merge deployable threshold** — When does `apps/identity/` earn its own service vs. staying in apps/web? | `specs/data-separation.md` § 13 |
| 3 | **Embed widget home** — When does `packages/embed-ui/` graduate to `apps/embed/`? | `specs/data-separation.md` § 13 |
| 4 | **API gateway** — Programmatic POST access: direct on `apps/core-api` or build `apps/api-gateway/`? | `specs/data-separation.md` § 13 |
| 5 | **Partial enrichment failure** — Serve `partial-with-null` or `500` when a tier-2 enrichment read fails? | `specs/data-separation.md` § 13 |
| 6 | **Auth adapter swap mid-session** — Can the adapter change while a session is live? | `specs/auth-architecture.md` § Future Work |

---

## Documentation Cleanup

### Remaining

| File | Issue |
|------|-------|
| `docs/API.md` § People / CRM, Notifications | Already clarified that `/people/*` and `/notifications/*` are apps/web same-origin handlers (not core-api). No action — listed for awareness. |
| `docs/roadmap.md` § Phase 5 | "Deferred indefinitely" — revisit if AT Proto federation gets prioritized. |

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
