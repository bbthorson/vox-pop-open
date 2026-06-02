# Tech Debt and Architecture Drift

Living registry of code-theory drift, deferred migrations, and open design questions. Update this when items are resolved or newly discovered.

_Last updated: 2026-06-02_

---

## Architecture Drift (Code ≠ Theory)

Code that deviates from the documented hexagonal architecture.

### 1. FCM token store in the wrong layer

**File:** `apps/core-api/src/lib/fcm-token-store.ts`

**Rule:** All Firebase-specific code lives in `apps/core-api/src/adapters/outbound/firebase/`.

**Drift:** `fcm-token-store.ts` imports `firebase-admin/firestore` directly and sits in `lib/`. The `notifications.ts` route handler calls it directly — no port, no service, no `CoreServices` indirection. The file's own comment at line 17 acknowledges this and defers a proper service abstraction.

**Fix:** Move file to `apps/core-api/src/adapters/outbound/firebase/`. No port or domain service needed at current scope.

---

### 2. ~27 components still on legacy `useAuth()`

**Rule:** Consumers use `AuthPort` hooks (`useAuthState` / `useAuthAdapter` / `useAuthenticatedApi`), not the legacy `FirebaseAuthProvider + useAuth()`.

**Drift:** ~27 components including `LoginWidget`, `SettingsForm`, and phone surfaces still call `useAuth()`. The `AuthPort` migration (Phase C) is not yet scheduled.

**Fix:** Use the `port-useauth-consumer` skill to port one consumer at a time.

**Tracked in:** `specs/drafts/auth-finalization-plan.md` Phase C.

---

### 3. Several functions/ files have direct Firebase imports outside the adapter layer (blocked)

**Files:** `functions/src/feeds.ts`, `storage.ts`, `rss.ts`, `ivr/*`, `sms.ts`, `twilio-numbers.ts`, `adapters/twilio.ts`

**Drift:** These hold direct Firebase imports or external-API coupling that should sit behind outbound adapter interfaces. Blocked on Task D (service-to-service DI) or considered out of scope for core-api.

**Tracked in:** `specs/decoupling-migration.md` "Not yet ported" section.

---

### 4. In-process serverProxy calls that can move to HTTP

**Files:** oembed route, public RSS feed (`/feeds/[handle]/rss`), `/api/v1/organizations/[orgId]/prompts`

**Drift:** These call `promptService.getPromptData` in-process via `server-proxy-inprocess.ts` for primitive lookups only (no enrichment fanout), so they can cleanly migrate to the HTTP serverProxy path.

**Tracked in:** `specs/drafts/apps-web-service-shim-retirement.md` § "What's still valid" (pending migration to this document).

---

### 5. IVR / telephony not yet extracted to `apps/telephony/`

**Drift:** IVR code still lives in `functions/src/ivr/*`. The tier-2 data-separation model calls for it to become its own deployable.

**Tracked in:** `specs/data-separation.md` § 5.

---

### 6. `console.*` logging in `packages/core/services/`

**Rule:** `packages/core` services must have no Firebase imports and should receive a logger dependency — pino is used in `apps/core-api`.

**Files:** `services/users.ts`, `services/prompts.ts`, `services/rss.ts`, `services/feeds.ts`, `services/replies.ts`

**Drift:** These services call `console.error` / `console.warn` directly instead of using an injected logger. Any structured log context (request ID, etc.) is lost.

**Fix:** Accept a `Logger` dependency via constructor or parameter injection; pass the pino instance from the binding layer.

---

### 7. `as any` casts in test files

**Rule:** No raw casts (`as any`). Use proper test doubles or `as unknown as T` with a comment.

**Files (test-only):**
- `apps/core-api/src/adapters/inbound/rest/resolve.test.ts` lines 66, 87
- `apps/web/src/hooks/use-dashboard-data.test.ts` lines 46, 51
- `functions/src/triggers.test.ts` lines 124, 129, 163, 234

**Note:** `as unknown as T` in fixture construction across other test files is the accepted pattern and does not need fixing.

---

### 8. `notYetPorted` stubs still throwing in core-api outbound adapters

**Files:**
- `apps/core-api/src/adapters/outbound/firebase/users-dependencies.ts` line 228 — `getUserRecordByUid` throws
- `apps/core-api/src/adapters/outbound/firebase/organizations-dependencies.ts` — most write methods throw
- `apps/core-api/src/adapters/outbound/firebase/core-services-firebase.ts` — Batch A4 reply-write methods (`createReplyTransaction`, update, bulk) still stubbed

**Context:** These are intentional staging stubs (Batch A4/A5), not unintentional drift. Document here so the batch can be tracked to completion.

---

### 9. Last `firebase-admin` import in `apps/core-api` pending removal (PR-F3b stage 5)

**File:** `apps/core-api/src/adapters/inbound/rest/system-bluesky-identity.ts` line 20

**Drift:** Comment marks this as "the last production `firebase-admin` user in apps/web" to be removed in PR-F3b stage 5. Not yet done.

---

## Deferred Migrations

### Auth Phase C: 27-consumer `useAuth()` migration

_Covered above under Architecture Drift § 2._

---

### People enrichment split

**Spec:** `specs/people-enrichment-split.md`

Design is complete. Implementation deliberately deferred until `apps/identity/` is on the near-term roadmap.

**Trigger:** First request for cross-device person-identity merging or "mark @bob and +1234 as the same person."

---

### Magic-link auth path removal

**Files:** `LoginWidget.tsx` and related phone surfaces.

Marked "unused; OTP covers creators" in `specs/auth-architecture.md` lines 52–55 and scheduled for removal in `specs/drafts/identity-roadmap.md` § Decision 1. Still ships.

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

`TODO(profile-rssfeed)`: `rssFeedUrl` lives on `OrganizationRecord`, not `UserRecord`. The profile-publishing orchestrator (feature 3c) must load the user's primary org and merge the feed URL before calling `putRecord`.

---

### Panel search / filter UI stubbed

**File:** `apps/web/src/components/layout/PanelControls.tsx` line 4

`TODO(search-filter-rework)`: Panel-level search inputs have no wiring. Replies has no search at all; People's appbar-driven filtering was removed during header unification. Noted as a single co-designed pass once a filter/sort model is decided.

---

### AI enrichment: `data-model.md` not updated post-Stage-4b-ii

**Issue:** Stage 4b-ii (PR #503) migrated AI fields from `ReplyRecord` to `enrichments/replies/items/{id}` and ran the migration script in prod. But `specs/data-model.md` still describes those fields as living directly on `ReplyRecord`. Likely a doc inconsistency only — code is correct.

---

## Deferred Features

### AT Protocol follow-ups (3c–3e)

Tracked in detail in `specs/drafts/post-roadmap-followups.md` §§ 3c–3e.

- **3c.** Profile publishing (~3h)
- **3d.** Background retry queue for failed publishes (~4h)
- **3e.** "Publish all my prompts" backfill UX in Settings (~2h)

**Blocked separately:** Reply publishing deferred until a public-projection lexicon exists (would otherwise leak premium AI output fields).

---

### Passkeys

**Spec:** `specs/drafts/auth-passkeys.md` — Phase E, deferred. Re-derive after Phase C (`useAuth()` migration) is complete.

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

`router.refresh()` causes full layout re-fetches; `await serverProxy.*` blocks every navigation cold. Three concrete improvements identified and deferred — bigger than one PR.

**Tracked in:** `specs/drafts/post-roadmap-followups.md` § 4a.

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

### Delete or archive

| File | Reason |
|------|--------|
| `specs/drafts/apps-web-service-shim-retirement.md` | Line 1: explicitly "SUPERSEDED by `specs/data-separation.md`". The "What's still valid" action items should move into the Architecture Drift section here, then the file deleted. |
| `specs/drafts/post-cleanup-docs-pass.md` | References PRs #378–#383 (all shipped). Verify whether the pass itself ran; if so, delete. |
| `specs/client-caller-split.md` | Marked at line 3 as "historical decision record (Option B approved 2026-04-26)". Consider moving to `docs/decisions/` or deleting. |

---

### Update to reflect current reality

| File | Issue |
|------|-------|
| `specs/data-model.md` § AI Enrichment | Still describes AI fields on `ReplyRecord` directly. Should reflect Stage 4b-ii: those fields now live at `enrichments/replies/items/{id}`. |
| `docs/roadmap.md` § Future Features | "Gemini AI Integration" and "Consumer Voicemail Replacement" are no longer speculative — both are in-flight or shipped. Update status accordingly. |
| `docs/API.md` § People / CRM | Says endpoints "removed from @vox-pop/core-api" without noting they still exist in `apps/web` as hosted-product endpoints. Clarify. |
| `specs/auth-architecture.md` § reCAPTCHA | Says old `recaptchaRef/recaptchaReady` was "removed", then notes it still exists in `LoginWidget`, `SettingsForm`, and phone surfaces. Clarify scope: removed from TwoDots flow specifically; still present in Phase C targets. |
| `specs/signed-url-migration.md` | Status: "Complete (2026-05-28)". Lines 199–244 (historical Phase 2/3 plan) are obsolete — trim to summary only. |

---

### CLAUDE.md navigation gaps

These files are worth adding to the Agent Navigation Guide in `CLAUDE.md`:

- `specs/drafts/auth-finalization-plan.md` — required context for any Phase C auth work
- `specs/drafts/post-roadmap-followups.md` — AT Protocol polish + loading paradigm candidates
