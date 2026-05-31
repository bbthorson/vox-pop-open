# Auth/identity finalization plan

> **Project plan** — sequencing + dependency graph for finishing the
> auth/identity work. Not an architecture doc. Authored 2026-05-30
> after Bugs 1/2/3 from `post-roadmap-followups.md` shipped as point
> fixes (#514, #515, #518) and the canonical contract landed (#516
> spec, #517 implementation, #519 cross-reference pointers).
>
> **Doc lifecycle:** delete this file at the END of the finalization —
> after Phase B § B.5 has folded `auth-hardening.md` into
> `auth-architecture.md` AND Phase B.6 + all of Phase C have shipped.
> This file is the workplan for those later phases too, so deleting it
> at B.5 (as an earlier draft of this doc proposed) would orphan the
> Phase C and B.6 instructions before they run. The last commit of the
> finalization should delete this file in the same commit that posts
> the "finalization done" summary.
>
> **Companion docs (read alongside):**
> - [`specs/auth-architecture.md`](../auth-architecture.md) — the live,
>   now-canonical architecture doc. As of B.5 it has **absorbed**
>   `auth-hardening.md` (the design rationale → its § Background; the
>   forward-looking parts → its § Future Work). `auth-hardening.md` was
>   deleted in that fold — git history has the original for anyone who
>   wants the as-written design.
> - [`specs/drafts/post-roadmap-followups.md`](post-roadmap-followups.md)
>   — handoff doc that catalogued Bugs 1–4 and led to this work.

## Where we are

### Shipped (merged to master before this plan was written)

| PR | What |
|---|---|
| #510 | Original post-roadmap follow-up plan (Bug list) |
| #511 | AT Proto safety fixes on #509 |
| #512 | `SESSION_ENCRYPTION_KEY` secret reference in `apphosting.yaml` |
| #513 | Persist `at://` URI to PromptRecord after publish (closes 3a) |
| #514 | Bug 3 — save-first prompt create |
| #515 | Bugs 1+2 — public-reply (lazy reCAPTCHA + save-first sending phase + forceRefresh dropped in ReplyDot + container fallback + refresh-page copy) |
| #516 | `specs/drafts/auth-hardening.md` — design doc |
| #517 | **Step 1** — `packages/core/ports/auth-port.ts` (the canonical contract) |
| #518 | Bug 4 — Listen/Record button sizes + Play-icon margin fix |

### What's done so far in the migration

Per the sequenced steps (originally `auth-hardening.md` § 2.2, now detailed in this plan below):

- **Step 1: Define the canonical `AuthPort` contract** — ✅ Landed in #517.
- **Step 2: `FirebaseAuthAdapter`** — ✅ Landed in #522.
- **Step 3: `StubAuthAdapter`** — PR #523 in review (the adapter + tests; call-site wiring deferred to Step 6 per its scope note).
- **Step 4: Drop default `forceRefresh: true`** — ✅ Complete. Verified there are no remaining per-action force-refresh call sites to sweep: `ReplyDot.submitReply` was fixed in #515, and the `apps/web` `authenticatedApi` architecture already makes force-refresh opt-in (`getTokenOrThrow` defaults `false`; only the 401-retry path forces `true`). The only `getIdToken(true)` calls anywhere (apps/web, embed-ui, mobile) are 401-retry paths — the legitimate case. See the Step 4 section below for the audit.
- **Step 5: `Result` migration + error catalog** — 🟡 Catalog landed: `apps/web/src/lib/auth/auth-error-messages.ts` (`describeAuthError` with the exhaustiveness canary) + apps/web consumers (`AuthGate`, dashboard error boundary) source copy from it; `auth-architecture.md` § Token Handling updated (B.2). **Deferred:** wiring the `Result`-returning `getToken` through to call sites — folded into the incremental per-consumer migration (now Phase C). See the Step 5 section.
- **Step 6: Hoist provider + adapter injection** — 🟡 Topology landed (PR #526): `AuthAdapterScope` + `useAuthAdapter()` (Firebase-free, stub default) mounted at root; `AuthenticatedProviders` injects the Firebase adapter as a module singleton (state survives cross-group remount); B.3 doc fold done. Per the "topology first" decision, the legacy `useAuth()`/`FirebaseAuthProvider` + all 27 consumers are **untouched** — migrating them onto `useAuthAdapter()` and retiring the per-layout provider (which fully closes the remount race) is **Phase C** via the `port-useauth-consumer` skill. See the Step 6 section for the scope decision.
- **Step 7: reCAPTCHA into `AuthPort`** — 🟡 Landed (PR #527, pending manual QA). `AuthGate`/`PublicPrompt` now acquire the verifier + run phone sign-in through `useAuthAdapter()` (`getRecaptchaVerifier` + `signIn` + `confirmSignIn`); error copy comes from the Step 5 catalog. `TwoDotsAuthContext` lost its `recaptchaRef`/`recaptchaReady`/`setRecaptchaReady`. Also fixed a latent Step-2 adapter bug: `getRecaptchaVerifier` now returns a `Proxy` that forwards the full Firebase `ApplicationVerifier` (incl. `type`), so the verifier is actually usable by `signInWithPhoneNumber` (a bare `{verify,clear}` failed `auth/argument-error`). B.4 doc fold done. **Acceptance gate:** the Bug-1 live reCAPTCHA/SMS flow can't run in CI — needs manual QA before merge. See the Step 7 section.
- **Remaining:** the 27-consumer `Result` migration (Phase C) + the other phone surfaces (`LoginWidget`/`SettingsForm`/link-phone) onto the port; doc fold B.5 (after all Phase A) ; B.6 passkeys re-derive; Phase C tooling/memory; B.7 delete this plan.

## Definition of "finalized"

Tight scope:

1. **Client-side auth runs against `AuthPort`** end-to-end. No more direct `firebase/auth` imports from React components; no `useAuth()` callers reading from a state machine that doesn't exist.
2. **Server-side auth** (`require-session`, the session cookie verification path) is **unchanged** — settled in PR-F3b, stays settled.
3. **`apps/identity/` is not built** — but every decision in the new auth surface is verified DID-portable and tier-2-friendly via the docs. Future extraction is "drop-in adapter + extract people/CRM," not a redesign.
4. **One canonical doc** for the client-side auth/identity story. `auth-architecture.md` is the live description; the design doc has folded in (B.5 done). ✅
5. **Cross-references in place** — anyone reading `auth-architecture.md` finds their way to `people-enrichment-split.md` / `people-lexicon-prior-art.md` / `data-separation.md` § identity service without grepping. (✅ landed in #519.)

What's **not** in "finalized":
- Building `apps/identity/`
- Implementing the AT Proto `DidAuthAdapter` (Step 8 future-flagged)
- Passkey implementation (auth-passkeys.md re-derived against port, but no code lands)

---

## Plan, in four phases

### Phase A — Land the migration (Steps 2–7)

Each step is an independently shippable PR with explicit acceptance criteria (originally from `auth-hardening.md` § 2.2, now detailed in this plan below).

#### Step 2 — `FirebaseAuthAdapter` implementing `AuthPort`

**Effort:** ~½ day. Largest single step.

**Goal:** A working adapter that the existing `FirebaseAuthProvider` switches to internally, while keeping the current `useAuth()` shape so no call sites change yet.

**Concrete moves:**
- New `apps/web/src/lib/auth/firebase-adapter.ts` implementing `AuthPort` from `@vox-pop/core/ports/auth-port`.
- Internally wraps the Firebase SDK code that today lives in `FirebaseAuthProvider.tsx` (the `onAuthStateChanged` listener, the `getIdToken` call, the `signInWithPhoneNumber` flow).
- Existing `FirebaseAuthProvider` becomes a thin shim that wires the adapter into the React context shape.
- New unit tests:
  - state transitions (hydrating → signed-in / signed-out)
  - `getToken({ forceRefresh })` returning `Result`
  - `whenReady(timeoutMs)` returning `Result` (including timeout path)
  - `getRecaptchaVerifier()` idempotent on repeat calls
  - `signIn({ method: 'firebase-phone', ... })` happy path + invalid-credential path

**Acceptance:**
- All 287 apps/web tests still pass (use the existing assertions; the `useAuth()` surface shape is unchanged).
- New `firebase-adapter.test.ts` covers all state transitions + Result variants for `getToken`.
- `npm run typecheck` clean across all workspaces.

**Blocks:** Step 3, Step 4, Step 5.

**Task:** #13

#### Step 3 — `StubAuthAdapter` for anonymous routes

**Effort:** ~¼ day.

**Goal:** Anonymous routes use the explicit stub adapter instead of the throwing-proxy stubs in `FirebaseAuthProvider.tsx`.

**Concrete moves:**
- New `apps/web/src/lib/auth/stub-adapter.ts` — `AuthPort` implementation that returns `signed-out` from `getState()` and rejects every lifecycle call with `err({ code: 'not-signed-in' })`.
- Remove the `stubContextValue` + `throwingHandle` patterns from `FirebaseAuthProvider.tsx`.
- No call-site changes yet — that lands in Step 6 when the provider hoists.

**Acceptance:**
- SDK chunk size on anonymous routes (`/@handle`, marketing pages) unchanged (~200kB savings still preserved). Measure via `next build` output.
- The `AppLayout` auth-context trap (per `project_applayout_auth_trap.md` memory) is no longer a trap — `useAuth()` returns the stub adapter's predictable state, not a throwing proxy.

**Blocks:** Step 6 (the hoist needs both adapters available).

**Task:** #14

#### Step 4 — Drop default `forceRefresh: true` (broad sweep) ✅ Complete (no code changes — verified)

**Effort:** 1–2 hours (turned out to be a verification pass, not a sweep).

**Goal:** Honor the priority lever signaled at the start of the planning conversation. `ReplyDot.submitReply` already changed in #515; sweep the rest.

**Outcome:** There was nothing left to sweep. The audit below found **zero** remaining per-action force-refresh call sites. The premise from `auth-hardening.md` § Step 4 ("the current adapter passes `forceRefresh: true` on every protected call") describes a pre-#515 state that no longer exists — the `authenticatedApi` refactor (`feat(auth): add authenticated API client with TokenProvider abstraction`) already made force-refresh opt-in, and #515 fixed the one remaining hardcoded caller (`ReplyDot`).

**Audit (run on master after #515):**
- `grep -rn "getIdToken(true)\|getToken(true)\|forceRefresh: true" apps/web/src packages/embed-ui/src apps/mobile/src` →
  - **apps/web:** none. `authenticated-client.ts` `getTokenOrThrow(forceRefresh = false)` defaults `false`; the only force-true is the 401-retry at `authenticated-client.ts:53` (legitimate). `FirebaseAuthProvider` and `PublicPrompt` *pass through* `forceRefresh`, never hardcode `true`.
  - **packages/embed-ui:** none. The `getToken(true)` strings in `ReplyDot.tsx` are explanatory comments documenting the #515 fix; the actual call uses the default (`forceRefresh: false`).
  - **apps/mobile:** three `getIdToken(true)` calls (`api-client.ts:95`, `api-client.ts:200`, `telephony-client.ts:86`) — all 401-retry paths ("Auto-retry once on 401 with a forced token refresh"), the legitimate case. (Mobile is also outside this finalization's apps/web scope.)
- `forceRefresh: true` on the 401-retry path in `apps/web/src/lib/api/authenticated-client.ts:53` is **retained** — that's the legitimate case.

**Acceptance:**
- ✅ No per-action force-refresh remains: a reply submit / prompt create / settings save uses the cached token (Firebase auto-refreshes ~5 min before expiry).
- ✅ No regression on 401-retry: an explicitly-staled token still triggers refresh-then-retry (`authenticated-client.ts:53`, and the mobile equivalents).

**Blocks:** Nothing structurally; this was a behavior-only verification.

**Task:** #15

#### Step 5 — Migrate to `Result<T, AuthError>` + collapsed error catalog 🟡 Catalog landed; call-site migration folded into Step 6

**Effort:** ½–1 day. Mechanical migration; touches many files.

**Goal:** All `getToken()` callers handle the typed error union exhaustively. Single shared error-message catalog.

**Slicing decision (made when Step 5 was executed):** the catalog half shipped as its own PR; the call-site `Result` half folds into Step 6. Reason — a `Result`-returning `getToken` only *reaches* a call site once the call site reads from an injected `AuthPort` adapter, which is exactly what the Step 6 hoist does. Until then, callers use the legacy `authenticatedApi` (`Promise<string | null>`). Rewriting them to `result.ok`/`result.error.code` before the adapter is wired would mean building a throwaway transitional bridge over `authenticatedApi`. So Step 5's PR delivered the catalog + collapsed the apps/web display strings (the parts that are real *now*), and Step 6 carries the per-caller `Result` switch as it wires each layout's adapter.

**What landed in the Step 5 PR:**
- ✅ `apps/web/src/lib/auth/auth-error-messages.ts` — `describeAuthError` with the exhaustiveness canary, full tests.
- ✅ apps/web consumers collapsed onto the catalog: `AuthGate` ("Authentication not ready" → `hydrating`), the dashboard error boundary (session-expired → `refresh-failed`).
- ✅ `auth-architecture.md` § Client-Side Token Handling updated with the catalog + `Result` direction (this is the B.2 doc fold, done early per the doc-update discipline).
- ❎ **`ReplyDot` is NOT a catalog consumer** — `packages/embed-ui` takes no `@vox-pop/core`/apps-web dependency (it's the portable carve-out; see its `ports.ts`). Its inline strings stay. The plan's original consumer list named ReplyDot, but the package boundary forbids it.
- ❎ **"Failed to send reply." stays put** — it's a generic submit/network failure, not an `AuthError`, so it doesn't belong in the auth catalog.

**Concrete moves:**
- New `apps/web/src/lib/auth/auth-error-messages.ts`:
  ```ts
  // Maps AuthError.code → user-facing copy + recovery action.
  // Exhaustive switch — TypeScript fails the build if a new
  // AuthError variant lands without a message mapping.
  export function describeAuthError(error: AuthError): {
      message: string;
      recovery: 'refresh' | 'sign-in' | 'wait' | 'contact-support';
  } { ... }
  ```
- All `getToken()` callers updated to match against `result.ok` / `result.error.code`.
- `AuthGate`, `ReplyDot`, `dashboard/error.tsx`, any other consumer of the legacy null-token error strings → consume the shared catalog.
- The 5 fragmented strings ("Authentication not ready" / "Not authenticated. Please sign in and try again." / "Session expired. Please refresh the page..." / "Session lost during submit..." / "Failed to send reply.") collapse to a 1:1 code→message map. Already partially done in #515 (the "refresh the page" rewrite).

**Acceptance:**
- TS compile fails if a new auth-error code is added without a message-catalog entry (this is the canary).
- Manual test: trigger each variant (no token / hydrating-too-long / bad OTP / rate-limited) and verify the right copy + recovery instruction appears.
- All affected tests still pass.

**Blocks:** Step 6 (hoist relies on stable call sites), Phase B § "Token Handling" section update, Phase C `port-useauth-consumer` skill, Phase B § auth-passkeys.md re-derivation.

**Task:** #16

#### Step 6 — Hoist `AuthProvider` to root + per-layout adapter injection 🟡 Topology landed; consumer migration → Phase C

**Effort:** ½–1 day. Most architectural step.

**Goal:** Eliminate the cross-route-group remount race (Bug 3's amplifier).

**Scope decision (made when Step 6 was executed — "topology first"):** the concrete moves below entangle two things the linear plan numbering obscured: (a) the *topology* (root-persistent adapter provider + per-layout injection), and (b) migrating all **27** `useAuth()` consumers off the rich legacy context (`authenticatedApi`/`authService`/raw `auth`/`logout`/…) onto the narrower `AuthPort`. (b) is large and risky, and the plan *already* allocates it to Phase C's `port-useauth-consumer` skill (one consumer at a time). So Step 6 shipped **(a) only**:

- ✅ `auth-adapter-scope.tsx` — `AuthAdapterScope` + `useAuthAdapter()`, Firebase-free, context defaults to `stubAuthAdapter`.
- ✅ Root `<AuthAdapterScope>` mount in `app/layout.tsx` (stub default) — the root-persistent holder.
- ✅ `lib/auth/firebase-adapter-instance.ts` — `getFirebaseAuthAdapter()`, a lazy client-side **module singleton** wiring the real `FirebaseAuthService` + `initRecaptchaVerifier`; SSR/no-Firebase falls back to the stub. Injected via `AuthenticatedProviders` (one edit covers all 6 authenticated layouts) — kept there rather than editing each layout, and *alongside* (not replacing) `FirebaseAuthProvider`.
- ✅ Because the adapter is a singleton, its `onAuthStateChanged` state survives the `AuthAdapterScope` remount on cross-group nav — the real structural win available without touching consumers.
- ❎ The legacy `FirebaseAuthProvider` is **not** retired and the 27 consumers are **not** migrated — that's Phase C. The remount race is therefore *mitigated* (adapter state is stable) but only *fully* closed once consumers read from `useAuthAdapter()` and the per-layout legacy provider is removed.
- ❎ "Each `<AuthenticatedProviders>` wrap replaced" (below) did NOT happen — `AuthAdapterScope` was *added* inside `AuthenticatedProviders`, not swapped in, since the legacy surface must stay live for unported consumers.

**Concrete moves:**
- New `apps/web/src/components/auth/auth-adapter-scope.tsx` — `<AuthAdapterScope adapter={...}>` thin context provider.
- New (or extended) root-level `<AuthProvider>` mount in `app/layout.tsx`. The provider holds the *current* adapter; effects in the React tree key off the adapter reference, not the provider mount.
- Each existing `<AuthenticatedProviders>` wrap replaced:
  - `app/(focus)/layout.tsx` → `<AuthAdapterScope adapter={FirebaseAuthAdapter}>`
  - `app/(dashboard)/layout.tsx` → same
  - `app/(public)/[handle]/[promptId]/layout.tsx` → same
  - `app/(public)/dev-login/layout.tsx` → same
  - `app/(public)/auth/layout.tsx` → same
- Anonymous routes get either nothing (root default = `StubAuthAdapter`) or an explicit stub scope.
- Cross-layout navigation: adapter swaps, provider doesn't unmount.

**Acceptance:**
- Bug 3's `beforeunload`-during-route-group-switch scenario is structurally impossible (no more provider unmount mid-flow).
- Measured SDK chunk size: anonymous routes still ~200kB smaller than authenticated. Use `next build` output to verify.
- All 287+ tests still pass.

**Blocks:** Step 7 (reCAPTCHA needs a stable mount), Phase B § "Core Components" section update.

**Task:** #17

#### Step 7 — Move reCAPTCHA into `AuthPort` 🟡 Landed (PR #527, pending manual QA)

**Effort:** ~¼ day (ran longer — it's a live-flow consumer port, not a swap).

**Goal:** reCAPTCHA stops being a public-page-specific concern; any surface that wants phone-OTP gets it via `auth.getRecaptchaVerifier()`.

**What actually happened (notes from execution):**
- It was **not** a standalone swap. To consume `auth.getRecaptchaVerifier()`, `AuthGate`/`PublicPrompt` had to read the adapter via `useAuthAdapter()` — i.e. Step 7 *is* a Phase-C-style consumer port of those two components. And the verifier can't be passed to the legacy `authService.signInWithPhoneNumber` (see the adapter bug below), so the sign-in + OTP-confirm paths also moved onto `auth.signIn` / `auth.confirmSignIn`. Their bespoke error strings now route through the Step 5 catalog.
- **Latent Step-2 bug fixed:** `getRecaptchaVerifier()` previously returned a bare `{ verify, clear }` wrapper. Firebase's `signInWithPhoneNumber` needs a full `ApplicationVerifier` (notably `type: 'recaptcha'`), so that wrapper would have failed `auth/argument-error` the first time a consumer actually used it. It was unreachable until this step (topology-first). Now it returns a `Proxy` that forwards the real verifier's whole surface while intercepting `clear()` for cache invalidation.
- **Scope held:** only the public-prompt TwoDots flow moved. `LoginWidget`, `SettingsForm`, and the settings link-phone page still construct their own `RecaptchaVerifier` — separate surfaces, Phase C.
- **Acceptance is manual:** the Bug-1 scenario (auth sheet on `?pending=` mount, no "Authentication not ready") and the real reCAPTCHA/SMS round-trip can't run in vitest/CI. The adapter logic (`getRecaptchaVerifier` Proxy/`type`-forwarding, `signIn`/`confirmSignIn` classification) and catalog copy are unit-tested; the end-to-end flow needs manual QA on the emulator/device before merge.

**Concrete moves:**
- `FirebaseAuthAdapter.getRecaptchaVerifier()` implements the lazy-init logic factored out of `apps/web/src/lib/auth/recaptcha-init.ts` (the helper PR #515 introduced).
- `TwoDotsAuthContext` (`apps/web/src/components/public/TwoDotsAuthContext.tsx`) loses `recaptchaRef`, `recaptchaReady`, `setRecaptchaReady`. Keeps `mergeState`, `setBottomDotAction`, etc.
- `EditorialPublicPrompt`'s preload `useEffect` either calls `auth.getRecaptchaVerifier()` proactively as a perf hint, or gets deleted entirely (the adapter owns the laziness).
- `AuthGate.handleDial` calls `auth.getRecaptchaVerifier()` directly; the lazy fallback in `handleDial` itself can be deleted because the adapter handles it.
- `apps/web/src/lib/auth/recaptcha-init.ts` becomes adapter-internal — either delete the file (logic inlined in the adapter) or keep as an exported helper used only by the adapter.

**Acceptance:**
- `TwoDotsAuthContext` interface shrinks to just merge-animation state + bottom-dot action.
- reCAPTCHA preload + lazy init are one code path.
- The Bug 1 scenario still resolves correctly (test: open auth sheet immediately on `?pending=<id>` mount; no "Authentication not ready" error).

**Blocks:** Phase B § "reCAPTCHA Init" section update.

**Task:** #18

### Phase B — Documentation unification

Runs in parallel with Phase A — each Phase-A step has a doc consequence.

#### B.1 — Cross-reference block + roadmap pointer ✅ Landed in PR #519

(Already in flight at branch creation time.)

#### B.2 — Update `auth-architecture.md` § "Client-Side Token Handling"

**After:** Step 5 (Result migration).

**What changes:** The current section at `auth-architecture.md` § "Client-Side Token Handling" describes the `Promise<string | null>` shape that's being retired. Rewrite to describe the `Result<T, AuthError>` shape, the typed `AuthError`, the message catalog at `auth-error-messages.ts`. Include a worked example of a caller doing exhaustive switching on `result.error.code`.

**Effort:** ½ hour.

**Task:** #19 (the section-by-section sweep)

#### B.3 — Update `auth-architecture.md` § "Core Components"

**After:** Step 6 (hoist).

**What changes:** The `FirebaseAuthProvider` subsection currently describes the per-layout mount story. Rewrite to describe the root-mounted `AuthProvider` + per-layout `AuthAdapterScope` injection pattern. The `AuthService` subsection ("Single abstraction over Firebase Auth") gets re-cast — the adapter is the new abstraction.

**Effort:** ½ hour.

**Task:** #19

#### B.4 — Update `auth-architecture.md` § "reCAPTCHA Initialization"

**After:** Step 7.

**What changes:** Rewrite from "public-page UX concern" framing to "auth-port responsibility." Point at `auth.getRecaptchaVerifier()`.

**Effort:** ½ hour.

**Task:** #19

#### B.5 — Fold `auth-hardening.md` INTO `auth-architecture.md` ✅ Done

**After:** All of Phase A (Steps 2–7) complete. ✅

**What happened:**
- The failure-modes catalog from `auth-hardening.md` Part 1 became the `auth-architecture.md` § "Background: Why the typed auth port exists" section (failure modes + design-principles table).
- The Part 1 design (port shape, adapter strategy, React surface) was already captured in `auth-architecture.md` post-B.2/B.3/B.4 (the `Result`/catalog, `AuthAdapterScope`, and reCAPTCHA sections) + the contract code, so it wasn't re-duplicated.
- Step 8 (DID adapter) + the open questions (adapter-swap-mid-session, 4a overlap) + the embed `Pick<>` design became `auth-architecture.md` § "Future Work".
- Deleted `specs/drafts/auth-hardening.md` (the original lives in git history). Its top-banner pointer + the "where the contract lives" entry in this plan were repointed at the folded sections.
- **DID NOT** delete `specs/drafts/auth-finalization-plan.md` (this file) — Phase B.6 and Phase C still depend on the per-step instructions inside it. The deletion happens in B.7, as the very last commit of the finalization.

**Effort:** 1–2 hours.

**Task:** #19

#### B.6 — Re-derive `auth-passkeys.md` against `AuthPort` ✅ Done

**After:** Step 5 (the `Result` migration locks in the shape passkeys would integrate against). ✅

**What landed:** `auth-passkeys.md` gained a "Client integration against the `AuthPort`" section re-expressing passkey **sign-in** as a `{ method: 'passkey' }` `SignInOptions` variant (single-step — no `confirmSignIn`; `SignInResult` variant `{ method: 'passkey' }`). The `FirebaseAuthAdapter` owns the WebAuthn `startAuthentication` → verify → `signInWithCustomToken` orchestration internally; components call `auth.signIn({ method: 'passkey' })` via `useAuthAdapter()`. Documented: passkey errors map onto the existing `AuthError` catalog except user-cancel (`NotAllowedError`), which needs a `{ code: 'cancelled' }` variant added *when the adapter lands*; **registration** stays a Settings-scoped `registerPasskey()` helper (not a port method — it doesn't change auth state). The legacy-shaped client bits (§§ 6.4 / 8.2 / E.2) are flagged inline as superseded. Backend (§§ 3–11) unchanged — port-independent. No code lands. The `auth-architecture.md` "See also" passkeys line was updated to match.

**Original framing (kept for reference):**

**What changes:** The existing draft at `specs/drafts/auth-passkeys.md` (~395 lines) is shaped against the legacy `useAuth()` API. Rewrite passkey sign-in / register to land as a third `SignInOptions` variant on the port:

```ts
export type SignInOptions =
    | { method: 'firebase-phone'; phoneNumber: string; verifier: RecaptchaVerifierLike }
    | { method: 'passkey'; userVerification?: 'required' | 'preferred' }
    // Future: { method: 'did-oauth'; ... }
    ;
```

No code lands; the draft just stays buildable for whenever product wants passkeys.

**Effort:** ½ day.

**Task:** #20

#### B.7 — Final cleanup: delete the workplan scaffolding

**After:** B.5 + B.6 + all of Phase C complete.

**What changes:**
- `git rm specs/drafts/auth-finalization-plan.md` (this file). Its job is done — the architecture lives in `auth-architecture.md`, the historical record lives in git for anyone who wants the migration's reasoning.
- The same commit should include a one-line "finalization complete" note somewhere lasting — e.g., a memory entry at `project_auth_finalization_done.md` capturing the date + the PRs that landed it, so future sessions don't try to "finish" the already-finished work.

**Acceptance:** `git log --oneline -- specs/drafts/auth-finalization-plan.md` shows both the creation and deletion commits; the architecture doc is the single source of truth; no orphaned references to the deleted plan doc remain in CLAUDE.md or memory files.

**Effort:** 15 minutes.

**Task:** Not separately scheduled — fold into the last Phase C PR.

### Phase C — Tooling and memory

Runs after Step 5 (when the new patterns are stable enough to be worth codifying).

> **Direction update (2026-05-31):** **magic link is being dropped** (unused;
> OTP covers creators — see [`identity-roadmap.md`](identity-roadmap.md)
> § Decision 1). So the remaining consumer migrations change shape:
> - **Magic-link port surface removed** (its own PR, ahead of LoginWidget):
>   the orphaned #535 `firebase-email-link` variants, `isEmailSignInLink`,
>   `which: 'email'` + adapter/catalog/tests. `linkPhone`/`confirmLinkPhone`
>   stay.
> - **`LoginWidget` (Batch 3 PR B) → phone-OTP-only**: delete the magic-link
>   UI/flow rather than migrate it.
> - `AuthService.sendMagicLink`/`signInWithMagicLink`/`isSignInWithEmailLink`
>   get deleted in the same pass.
> - After the migration completes, the next *new* capability is the
>   **`DidAuthAdapter`** (AT-Proto login — identity-roadmap Phase I), which
>   may add a `firebase-custom-token` `signIn` variant (the DID→Firebase
>   bridge). Org identity is **deferred**.

#### C.1 — New skill: `port-useauth-consumer` ✅ Skill + read-state pilot landed

**Status:** The skill exists at `.claude/skills/port-useauth-consumer/SKILL.md`, grounded in a **read-state pilot**: `PublicPageHeaderAction` (`PublicPromptHeaderActions.tsx`) migrated `user`/`loading` → `useAuthState()`, with a new `PublicPromptHeaderActions.test.tsx` (3 states under a fake-adapter `AuthAdapterScope`). The pilot surfaced two findings now baked into the skill: (1) the **`authenticatedApi` category** (18/27 consumers) needs a `useAuthenticatedApi()` hook (token-provider backed by `adapter.getToken`) — build it in the first HTTP batch; (2) the **`useAuthState()` SSR snapshot is `signed-out`**, so branch on `signed-in` vs. not (a `hydrating → null` branch adds an extra transition); add a `mounted` guard only when zero-flash is required. The skill also documents the batch order + the final-batch `FirebaseAuthProvider` retirement.

**What:** Mechanically port one `useAuth()` consumer from the legacy shape to the new `AuthPort` shape. Recipe:
1. Identify which port methods the caller uses (typically `getToken`, `signIn`, sometimes `state.user`).
2. Replace `getToken(true)` → `getToken()` (default forceRefresh: false post-Step 4).
3. Swap `if (!token)` → `if (!result.ok)` with exhaustive switch on `result.error.code`.
4. Pull error messages from `auth-error-messages.ts` (Step 5) — never invent new copy.
5. Run the touched component's tests; add a regression test if the caller is reached by a flow that didn't have one before.

**Location:** `.claude/skills/port-useauth-consumer/SKILL.md`.

**Effort:** ¼ day.

**Task:** #21

#### C.2 — Memory entry: `project_auth_port_layering.md`

**What:** One-page summary of the three-layer story:
- **Tier 1 (core-api)**: identity primitives (canonical user record, AT Proto OAuth identity writes, session-cookie verification). Source of truth for "who is this UID."
- **Tier 3 (clients)**: `AuthPort` for client-side auth state, token retrieval, sign-in flow, reCAPTCHA. Lives in `packages/core/ports/auth-port.ts` (contract) and `apps/web/src/lib/auth/*-adapter.ts` (implementations).
- **Tier 2 (future `apps/identity/`)**: people/CRM/merge state. Designed in `people-enrichment-split.md` + `people-lexicon-prior-art.md`. Not built yet; not in finalization scope.

Prevents future-me from re-deriving the distinction.

**Effort:** ½ hour.

**Task:** #21

#### C.3 — Update `feedback_auth_hygiene_bare_api.md` memory

**What:** Currently says "use `authenticatedApi` for protected `/api/v1/*` calls; same-origin carve-out defines exceptions." Post-port the rule generalizes: "use `auth.getToken()` + the shared API client; never read Firebase Auth instances directly from components."

**Effort:** ½ hour.

**Task:** #21

### Phase D — Future-flagged (NOT in finalization scope)

Tracked here so we don't lose them. Each ships when the timing's right and **does not gate** "finalized":

| Item | Where it lives | Trigger |
|---|---|---|
| Step 8: `DidAuthAdapter` for AT Proto OAuth | New adapter satisfying `AuthPort`. Touches no React component. | When AT Proto becomes a primary identity surface. |
| `apps/identity/` extraction | New Hono deployable per the `extract-tier-2-service` skill. | When the surface area (phone-merge + email-merge + atproto-merge + creator-CRM-merge UI) justifies it. Design pre-derived in `people-enrichment-split.md` + `people-lexicon-prior-art.md`. |
| Passkey implementation | The re-derived `auth-passkeys.md` (Phase B § B.6) is the design. | When product asks. |
| 4a loading-paradigm shift | Separate effort (post-roadmap doc § 4a). | The auth port already exposes hydration via `state.status === 'hydrating'` so this work isn't blocked from the auth side. |

---

## Dependency graph

```
Now (after #514–#518 + hopefully #519 merge)
   │
   ├─ Step 2: FirebaseAuthAdapter (#13) ────────────────┐
   │   blocks: 3, 4, 5                                  │
   │                                                    │
   ├─ Step 3: StubAuthAdapter (#14)                     │
   │   blocks: 6                                        │
   │                                                    │
   ├─ Step 4: forceRefresh sweep (#15)                  │  (parallel to 3)
   │   blocks: nothing structurally                     │
   │                                                    │
   ├─ Step 5: Result migration (#16) ───────────────────┤
   │   blocks: 6, B.2, B.6, C.*                         │
   │                                                    │
   ├─ Step 6: Hoist provider (#17) ────────────────────────┐
   │   blocks: 7, B.3                                       │
   │                                                        │
   └─ Step 7: reCAPTCHA into port (#18)                     │
       blocks: B.4                                          │
                                                            │
After all of A lands:                                       │
   ├─ Phase B.5: fold auth-hardening.md (#19 final commit)  ┘
   ├─ Phase B.6: re-derive auth-passkeys.md (#20)
   ├─ Phase C: tooling + memory entries (#21)
   │
After B.5 + B.6 + Phase C all complete:
   └─ Phase B.7: delete this plan doc + final memory note
```

**Critical path:** Step 2 → 5 → 6 → 7 → Phase B.5 → Phase C → Phase B.7 (delete plan doc).

**Estimated linear elapsed time:** ~3–4 working days of focused work. Steps 3 + 4 + 5 + B.6 + C.* can be parallelized for review but not for design — each wants the previous step's shape locked.

## Operational notes for picking this back up

### Branch hygiene
Every step is its own PR. No long-lived branches; rebase against master before each step starts.

### Verification gates per PR
- All apps/web tests passing (currently 287; should grow with each step's new tests)
- `npm run typecheck` clean across all workspaces (`@vox-pop/core`, `@vox-pop/core-api`, `@vox-pop/web`, `@vox-pop/embed-ui`, `@vox-pop/telephony`, `@vox-pop/embed`)
- `npm run lint` clean
- Gemini review cycle complete (see `.claude/skills/pr-gemini-review-cycle`)

### Doc-update discipline
Each Phase A step's PR should fold its post-state into the relevant section of `auth-architecture.md` in the same PR — don't let Phase B.2/B.3/B.4 lag behind. This keeps the doc accurate as the code changes; the final Phase B.5 fold becomes a smaller delta.

### Task IDs
The plan tasks are scaffolded in the project task list as #13–#21 (live at plan authoring time). If those have aged out by the time work resumes, recreate from this doc — the dependency edges are documented in the graph above.

### Where the contract lives
- **Canonical contract:** `packages/core/ports/auth-port.ts` (landed in #517)
- **Tests:** `packages/core/ports/auth-port.test.ts` (26 tests, pinning every variant + the exhaustive-switch pattern)
- **Design:** folded into `specs/auth-architecture.md` §§ Background + Future Work as of B.5 (the original `auth-hardening.md` was deleted; see git history).
- **Live architecture:** `specs/auth-architecture.md` (the single canonical doc).

### Things to NOT redo
- Don't re-derive the contract shape — it's locked in #517 + #516.
- Don't move the port to a different package — Open Question #1 resolved in favor of `packages/core/ports/`.
- Don't add new `AuthError` codes speculatively — wait for an adapter to need one.
- Don't push the SSR-heavy loading-paradigm work into this scope — it's tracked separately under `post-roadmap-followups.md` § 4a.

### Risks to watch
- **Step 6 (hoist) might surface unexpected SSR behavior** — anonymous routes that today don't pay the Firebase SDK chunk cost MUST continue not to. Measure `next build` output before/after. If chunk size regresses, the adapter pattern isn't actually keeping Firebase out — investigate the adapter's import graph.
- **Step 5 (Result migration) is the biggest "search-and-replace" PR** — easy to miss a `getToken()` caller. After landing, grep for `Promise<string \| null>` anywhere in apps/web to catch stragglers.
- **Cross-tab token refresh races** — `whenReady` with the 10s timeout default should handle this, but watch for sessions cleared in one tab affecting the other. If observed, add a regression test in `firebase-adapter.test.ts`.
