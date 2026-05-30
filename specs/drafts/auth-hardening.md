# Auth hardening (draft v2)

Status: **Draft for discussion**, written 2026-05-29. Supersedes the v1 draft that proposed five point fixes without a unifying contract. This redraft starts from project design principles, derives the target auth contract from them, and treats the bug fixes as consequences rather than goals.

## Why redraft

V1 catalogued five concrete failure modes (silent `null` from `getToken`, aggressive `forceRefresh`, racing readiness signals, per-layout provider remounts, fragmented error messages, reCAPTCHA filed under public-page UX) and proposed five matching point fixes (A–E). The corners that critique missed:

1. Five point fixes dressed up as a sweep, none at the contract level. Each individually shippable, but their convergence is incidental.
2. Didn't lean on principles the rest of the codebase already follows — hexagonal ports/adapters (`packages/core/ports/`), Zod-validated boundaries, public-first APIs, type-safety non-negotiable.
3. Didn't reconcile with the embed port that already exists (`packages/embed-ui/src/ports.ts`'s `AuthProvider`). That port is the cleanest auth shape in the codebase; the redraft should make it canonical, not work around it.
4. Treated auth as isolated — but `post-roadmap-followups.md` § 4a (the SSR-heavy loading-paradigm follow-up) overlaps materially. Not in scope to solve together, but the design has to be consistent with it.
5. Mentioned DID portability as a future concern rather than an active design constraint.

This v2 is in two parts: target-state design (the contract), then a migration plan derived from it.

---

# Part 1: Target-state design

## 1.1 Design principles (anchored)

Pulled from `CLAUDE.md`, `specs/auth-architecture.md`, `specs/architecture.md`, and the hexagonal pattern in `packages/core/`:

| Principle | Source | What it means for auth |
|---|---|---|
| **Hexagonal: ports + adapters** | `packages/core/ports/`, `apps/core-api/adapters/outbound/firebase/*` | The auth contract is a port. Firebase, future DID, and stub-anonymous are interchangeable adapters that satisfy it. |
| **Zod everywhere at boundaries** | `packages/shared/types/records.ts`, every API codec | Auth state and error are Zod-validated discriminated unions, not free-form TypeScript shapes that drift. |
| **Type safety non-negotiable** | `CLAUDE.md` Vibe Limit exception | No silent `null`. No optional fields that callers have to guess about. Exhaustive matching on auth-state variants. |
| **Public-first API** | `CLAUDE.md` | The auth surface is shaped like an SDK you'd ship publicly — small, principled, no internal handles leaking out. |
| **DID-portable** | `specs/auth-architecture.md` § TokenProvider, AT Proto roadmap | The contract anticipates AT Proto OAuth as a same-shape adapter, not a future refactor. |
| **Embed-portable** | `packages/embed-ui/src/ports.ts`, the embed carve-out | The port works for both Firebase-backed apps/web and the apps/embed Vite app (which today supplies `null` for auth and uses the pending-upload flow). |
| **Lazy SDK loading** | PR #397 — lazy-mount drops ~200kB on anonymous routes | Hoisting providers must not regress the SDK chunk savings. |

## 1.2 The auth port

Promote and extend the existing `AuthProvider` interface from `packages/embed-ui/src/ports.ts` to become the canonical auth contract. Move it to a new package — `packages/auth-port/` — so both `apps/web` and `apps/embed` consume the same interface without one being downstream of the other.

```ts
// packages/core/ports/auth-port.ts
// (Step 1 of the migration plan shipped this contract in PR #517 —
// the snippet below matches the as-landed shape, including the
// expansions from the Gemini review on that PR.)

import { z } from 'zod';

// State machine — the union of every shape the auth subsystem can be in.
// Exhaustive matching at use sites is enforced by the discriminated
// `status` field.
export const AuthStateSchema = z.discriminatedUnion('status', [
    z.object({
        status: z.literal('hydrating'),
        // No user yet — adapter is restoring from persistent storage
        // (Firebase IndexedDB, an AT Proto session blob, etc.) or
        // waiting on its first state callback.
    }),
    z.object({
        status: z.literal('signed-in'),
        user: z.object({
            uid: z.string(),
            phoneNumber: z.string().nullable(),
            // Other fields land here as adapters need them — but added
            // explicitly, with Zod, not by extending a generic User.
        }),
    }),
    z.object({
        status: z.literal('signed-out'),
        // Distinct from `hydrating` so consumers can render sign-in
        // UI without flicker — once the adapter knows the user isn't
        // signed in, it commits to that state immediately.
    }),
    z.object({
        status: z.literal('refresh-failed'),
        // Nullable because some refresh-failure paths can't recover
        // the pre-failure uid (corrupted local storage, session cleared
        // in another tab, adapter observing the failure pre-identity).
        // Emitters that DON'T know the uid MUST emit `null` rather
        // than omitting — matches the `phoneNumber` rule above.
        lastKnownUid: z.string().nullable(),
        error: z.string(),
    }),
]);

export type AuthState = z.infer<typeof AuthStateSchema>;

// Errors as a discriminated union. `Result<T, AuthError>` at every
// call site forces exhaustive handling. Variants split by lifecycle
// phase: pre-flight / state errors, sign-in errors, configuration
// errors. Adapters round-trip their errors through this schema, so
// any error path an adapter can produce MUST map to one of these
// codes — otherwise Zod throws at the adapter boundary.
export const AuthErrorSchema = z.discriminatedUnion('code', [
    // Pre-flight / state
    z.object({ code: z.literal('not-signed-in') }),
    z.object({ code: z.literal('hydrating') }),
    z.object({ code: z.literal('refresh-failed'), cause: z.string() }),
    z.object({ code: z.literal('session-lost') }),
    // Configuration
    z.object({ code: z.literal('verification-misconfigured'), cause: z.string() }),
    // Sign-in
    z.object({
        code: z.literal('invalid-credential'),
        which: z.enum(['phone', 'code', 'token']),
    }),
    z.object({
        code: z.literal('rate-limited'),
        retryAfterSeconds: z.number().optional(),
    }),
    z.object({ code: z.literal('internal-error'), cause: z.string() }),
]);

export type AuthError = z.infer<typeof AuthErrorSchema>;

// Result type — discriminated union.
// Forces exhaustive handling at the call site; no forgotten try/catch.
export type Result<T, E> =
    | { ok: true; value: T }
    | { ok: false; error: E };

// Sign-in is method-discriminated so adapters can refuse methods they
// don't implement at the type level. Today only `firebase-phone`;
// `did-oauth` lands in Step 8.
export type SignInOptions =
    | { method: 'firebase-phone'; phoneNumber: string; verifier: RecaptchaVerifierLike };

export type SignInResult =
    | { method: 'firebase-phone'; confirmationId: string };

export type ConfirmSignInOptions =
    | { method: 'firebase-phone'; confirmationId: string; code: string };

export interface AuthPort {
    // Reactive state — observers subscribe to changes. Returns an
    // unsubscribe. The current state is always synchronously
    // available via `getState()`.
    subscribe(callback: (state: AuthState) => void): () => void;
    getState(): AuthState;

    // Settles once when the auth subsystem has determined its initial
    // answer. Returns `Result<AuthState, AuthError>` so timeouts surface
    // through the value position (not as a rejection) — matches the
    // rest of the port and preserves stack-trace integrity.
    whenReady(timeoutMs?: number): Promise<Result<AuthState, AuthError>>;

    // Token retrieval — Result-typed, never returns null silently.
    // `forceRefresh` is OPT-IN, not default. The 401-retry path in
    // the API client passes `true`; user-triggered actions don't.
    getToken(opts?: { forceRefresh?: boolean }): Promise<Result<string, AuthError>>;

    // Phone-OTP. reCAPTCHA is auth infrastructure and lives here, not
    // in a public-page-specific context. Idempotent — repeated calls
    // return the same verifier.
    getRecaptchaVerifier(): Promise<Result<RecaptchaVerifierLike, AuthError>>;

    // Lifecycle. Sign-in is discriminated by `method` so adapters can
    // statically refuse methods they don't implement.
    signIn(opts: SignInOptions): Promise<Result<SignInResult, AuthError>>;
    confirmSignIn(opts: ConfirmSignInOptions): Promise<Result<void, AuthError>>;
    signOut(): Promise<Result<void, AuthError>>;
}

// Verifier wrapper — adapters shim Firebase's RecaptchaVerifier into
// this shape so the port stays SDK-agnostic.
export interface RecaptchaVerifierLike {
    verify(): Promise<string>;
    clear(): void;
}
```

Key shape decisions:

- **State machine, not flags.** `hydrating` / `signed-in` / `signed-out` / `refresh-failed` collapses three of v1's "racing signals" into one source of truth.
- **`Result<T, AuthError>` instead of throws.** Type system enforces both-branches handling. Exhaustive matching on `error.code` is checked by TypeScript.
- **No raw Firebase types in the port.** `RecaptchaVerifierLike` is a shim — adapters can wrap Firebase's verifier, a future DID equivalent, or a test fake.
- **`whenReady()` returns the settled state**, not just a `User | null`. Lets the caller distinguish `signed-out` from `refresh-failed` from `signed-in` exhaustively.

## 1.3 The adapter layer

Three adapters at target state, all implementing `AuthPort`:

| Adapter | Where | When mounted | SDK cost |
|---|---|---|---|
| `FirebaseAuthAdapter` | `apps/web/src/lib/auth/firebase-adapter.ts` (lifted from `FirebaseAuthProvider`) | Authenticated routes (dashboard, focus, public prompt) | ~200kB Firebase chunk |
| `StubAuthAdapter` | `apps/web/src/lib/auth/stub-adapter.ts` | Anonymous routes (public profile, marketing, OG) | Zero — never imports Firebase |
| `DidAuthAdapter` | `apps/web/src/lib/auth/did-adapter.ts` (future) | When AT Proto OAuth is the identity backend | ~50kB @atproto/oauth-client-browser |

The split honors PR #397's lazy-mount intent: the AuthProvider mounts once at the root, but it receives the adapter as a prop. Anonymous layouts inject `StubAuthAdapter` (no Firebase import → no chunk). Authenticated layouts inject `FirebaseAuthAdapter`. No more per-route-group `<AuthenticatedProviders>` mount/unmount.

```tsx
// app/(dashboard)/layout.tsx — future shape
import { FirebaseAuthAdapter } from '@/lib/auth/firebase-adapter';

export default function DashboardLayout({ children }) {
    // SSR session gate (unchanged from today).
    // Then provide the Firebase adapter to the (single, root-mounted)
    // AuthProvider via a context dispatcher.
    return (
        <AuthAdapterScope adapter={FirebaseAuthAdapter}>
            {children}
        </AuthAdapterScope>
    );
}
```

The `AuthAdapterScope` is a thin context provider — the heavy `AuthProvider` stays at root. Effects in the React tree key off the *current* adapter, not the *provider mount*. Cross-layout navigation doesn't unmount the provider.

## 1.4 The React surface

`useAuth()` becomes a thin, public-shaped adapter to the port:

```ts
// apps/web/src/components/auth/use-auth.ts — future shape
export function useAuth(): {
    state: AuthState;
    // Convenience: derives `state.status === 'signed-in' ? state.user : null`
    // so simple render decisions don't need a switch statement.
    //
    // `Extract<>` not a conditional type — TypeScript conditional
    // types only distribute over generic type parameters. Applied
    // directly to the concrete `AuthState` union, the conditional
    // type would resolve to `null` for every variant (since the union
    // as a whole isn't assignable to the signed-in shape). `Extract`
    // is the right utility here.
    user: Extract<AuthState, { status: 'signed-in' }>['user'] | null;
    getToken: AuthPort['getToken'];
    signIn: AuthPort['signIn'];
    confirmSignIn: AuthPort['confirmSignIn'];
    signOut: AuthPort['signOut'];
    getRecaptcha: AuthPort['getRecaptchaVerifier'];
};
```

Five returned things, no heavy SDK handles, no fragmented "is auth ready" guessing. Components that need more (e.g., the live Firebase Auth instance for some advanced use case) call out to the adapter explicitly — the typical surface stays narrow.

## 1.5 Server-side reconciliation (briefly)

Server middleware (`require-session`, the `(dashboard)/layout.tsx` session check) is **out of scope** for this hardening — it's already solid post PR-F3b. The client-side port and the server-side cookie verification stay parallel, agreeing on the user via the Firebase session cookie. Worth flagging only:

- Client port and server middleware can disagree briefly (cookie verified server-side; Firebase IndexedDB still hydrating client-side). This is intentional and bounded — server is source of truth for route gating, client port handles UX *inside* a gated route.
- The `whenReady()` promise should resolve faster than any user can navigate-and-act, so the disagreement window is invisible in practice.

## 1.6 Where this leaves the embed

`packages/embed-ui`'s narrower `AuthProvider` port (used by `ReplyDot`) becomes a `Pick<>`-derived subset of the canonical `AuthPort` — same shape, fewer methods. The canonical port stays full and non-optional so apps/web callers don't have to write `auth.signIn?.(...)` null-guards everywhere.

```ts
// packages/embed-ui/src/ports.ts — future shape
import type { AuthPort, AuthState } from '@vox-pop/core/ports/auth-port';

// ReplyDot only needs the read surface + token retrieval. Signing in
// happens on the host domain after the embed-redirect handoff —
// `signIn` / `confirmSignIn` / `signOut` / `getRecaptchaVerifier` never
// fire from inside the iframe.
export type EmbedAuthProvider = Pick<AuthPort, 'subscribe' | 'getState' | 'getToken'>;
```

Picking (rather than marking lifecycle methods optional on the full port) keeps the apps/web call sites cleanly typed — every method on `AuthPort` is callable without a null check, because the type system knows the adapter implements it.

`apps/embed/` can continue passing `null` for `EmbedAuthProvider` — its anonymous-upload + top-frame-redirect flow never reads auth state in-frame either. `apps/web`'s on-domain `ReplyDot` satisfies `EmbedAuthProvider` trivially since the canonical adapter implements the full `AuthPort`. No fork, one canonical contract, narrower view at the embed boundary.

---

# Part 2: Migration plan

## 2.1 Gap analysis

| Target | Current | Gap |
|---|---|---|
| `AuthPort` in `packages/auth-port/` | Inline `FirebaseAuthContextType` in `FirebaseAuthProvider.tsx`; partial `AuthProvider` port in `embed-ui/src/ports.ts` | Promote + extend the embed port |
| `AuthState` Zod-validated discriminated union | Three independent fields (`loading: boolean`, `user: User \| null`, `authService.currentUser`) | Collapse into one state machine |
| `Result<T, AuthError>` from `getToken` | `Promise<string \| null>` + thrown refresh errors | Wrap in Result; type-enforce handling |
| `forceRefresh: false` default | `getToken(true)` at every reply submit (`ReplyDot:298` post-#515, partially fixed) + 401-retry path | Drop user-triggered force; keep on 401-retry only |
| `whenReady()` settled promise | Components race three signals | Replace with one canonical promise |
| One root `AuthProvider`, adapter injected per layout | Per-route-group `<AuthenticatedProviders>` mount in 5 layout files | Hoist provider; layouts provide adapter, not provider |
| reCAPTCHA inside auth port | `recaptchaRef` in `TwoDotsAuthContext`; preload in `EditorialPublicPrompt` | Move into adapter, expose via port |
| Single auth-error catalog | 5 user-facing strings across `AuthGate`, `ReplyDot`, `dashboard/error.tsx` | Map `AuthError.code` to messages in one place |
| `DidAuthAdapter` (future) | `FirebaseAuthProvider` directly couples to Firebase Auth | Adapter pattern makes this drop-in |

## 2.2 Sequenced steps

Each step is an independently shippable PR with explicit acceptance criteria. Steps are ordered so the contract lands *before* migrations — callers update against a stable target, not a moving one.

### Step 1 — Define the canonical `AuthPort` contract ✅ Landed in PR #517

**Goal:** the canonical contract exists in code, with no consumers yet.

- Add `packages/core/ports/auth-port.ts` (co-located with existing port conventions; no new workspace package — resolved Open Q #1 in favor of the existing convention).
- Define `AuthPort` as an extended superset of the embed-ui `AuthProvider` port (embed gets a `Pick<>`-derived narrow view in Step 7, not optional methods on the canonical port).
- Add Zod schemas: `AuthStateSchema`, `AuthErrorSchema`.
- Add `Result<T, E>` discriminated-union type + `ok()` / `err()` helpers.
- Add `RecaptchaVerifierLike` shim type.
- Add discriminated `SignInOptions` / `SignInResult` / `ConfirmSignInOptions`.
- Add unit tests for schema parsing + `Result` narrowing.

**Acceptance (met):** the package builds, exports types + schemas, has parse-round-trip tests for each variant (26 tests passing as of PR #517).

### Step 2 — `FirebaseAuthAdapter` implementing the port

**Goal:** a working adapter that the existing `FirebaseAuthProvider` can switch to internally, while keeping the current `useAuth()` shape.

- New `apps/web/src/lib/auth/firebase-adapter.ts` implementing `AuthPort`.
- Internally wraps the same Firebase SDK code that lives in `FirebaseAuthProvider` today.
- Existing `FirebaseAuthProvider` becomes a thin shim that wires the adapter into the (current) React context shape. No call-site changes yet.
- Unit tests: state transitions, `getToken` returning `Result`, `whenReady` timeout.

**Acceptance:** all 287 apps/web tests still pass. No user-visible change. Provider internally uses the new adapter.

### Step 3 — `StubAuthAdapter` + replace stub-context pattern

**Goal:** anonymous routes use the explicit stub adapter instead of the throwing-proxy stubs.

- New `apps/web/src/lib/auth/stub-adapter.ts` — `AuthPort` that returns `signed-out` and rejects every lifecycle call with `AuthError('not-signed-in')`.
- Anonymous public routes (profile page, marketing) inject `StubAuthAdapter` via `AuthAdapterScope`.
- Removes the throwing-proxy `stubContextValue` from `FirebaseAuthProvider.tsx`.

**Acceptance:** SDK chunk size on anonymous routes unchanged (still ~200kB savings). The `AppLayout` auth-context trap (memory note) is no longer a trap — `useAuth()` returns the stub adapter's state, predictable.

### Step 4 — Drop default `forceRefresh: true`

**Goal:** the priority lever you called out. Land as a small PR after the adapter exists; trivial change against the new API.

- `ReplyDot.submitReply` drops the explicit `getToken({ forceRefresh: true })`.
- 401-retry path in the underlying API client keeps `forceRefresh: true` — this is the legitimate force-refresh case.
- No interface changes (the new `getToken` API already takes opts).

**Acceptance:** reply latency drops by 200ms–3s on every protected submit. No regression on the 401-retry case.

### Step 5 — Migrate to `Result<T, AuthError>` + collapsed error catalog

**Goal:** every call site that touches `getToken` or auth lifecycle handles the typed error union exhaustively. Single error-message catalog.

- All `getToken()` callers updated to match against `result.ok` / `result.error.code`.
- One shared `auth-error-messages.ts` maps `AuthError.code` → user-facing string + recovery action.
- `AuthGate`, `ReplyDot`, `dashboard/error.tsx` consume the shared messages.
- The pre-#515 string fragmentation (5 strings, 3 root causes) collapses to a 1:1 code → message map.

**Acceptance:** TypeScript compile fails if a new auth-error code is added without a message mapping (exhaustive switch). Manual test: each error variant surfaces the right copy.

### Step 6 — Hoist `AuthProvider` to root + per-layout adapter injection

**Goal:** eliminate the cross-route-group remount race (Bug 3's amplifier).

- One root `AuthProvider` mount in `app/layout.tsx`.
- Each existing `<AuthenticatedProviders>` wrap is replaced with `<AuthAdapterScope adapter={FirebaseAuthAdapter}>`.
- Anonymous routes get `<AuthAdapterScope adapter={StubAuthAdapter}>` (or nothing — root default could be stub).
- Cross-layout navigation: adapter swaps, provider doesn't remount.

**Acceptance:** Bug 3's beforeunload-during-route-group-switch scenario is structurally impossible (no more provider unmount mid-flow). Measured SDK chunk size: anonymous routes still ~200kB smaller than authenticated.

### Step 7 — Move reCAPTCHA into the port

**Goal:** reCAPTCHA stops being a public-page-specific concern; any surface that wants phone-OTP gets it via `auth.getRecaptchaVerifier()`.

- `FirebaseAuthAdapter.getRecaptchaVerifier()` implements the lazy init (factored out of `lib/auth/recaptcha-init.ts` from PR #515).
- `TwoDotsAuthContext` loses `recaptchaRef`, `recaptchaReady`, `setRecaptchaReady`.
- `EditorialPublicPrompt`'s preload effect either calls `auth.getRecaptchaVerifier()` proactively (kept as a perf hint) or deleted (port handles laziness).
- `AuthGate.handleDial` calls `auth.getRecaptchaVerifier()` directly; lazy-init logic moves into the adapter.

**Acceptance:** `TwoDotsAuthContext` shrinks to just the merge animation state. reCAPTCHA preload + lazy init are one code path.

### Step 8 (future) — `DidAuthAdapter` for AT Proto OAuth

**Goal:** AT Proto migration becomes adapter-swap, not a refactor.

- New `apps/web/src/lib/auth/did-adapter.ts` implementing `AuthPort` against `@atproto/oauth-client-browser`.
- Layouts that want DID-backed auth inject `DidAuthAdapter` instead of `FirebaseAuthAdapter`.
- Coexists with `FirebaseAuthAdapter` during migration — different routes can use different adapters.

**Acceptance:** AT Proto OAuth flow works end-to-end against the port without changing a single component.

## 2.3 Step ordering rationale

- **1 → 2** (contract before adapter) — the port has to exist before anything implements it.
- **2 → 3** (Firebase adapter before stub) — proves the port shape works against a real backend; stub becomes trivially derivable.
- **3 → 4** (stub before forceRefresh drop) — the forceRefresh drop is a one-line behavior change in the adapter; do it once the adapter is the single source of truth.
- **4 → 5** (forceRefresh before Result migration) — Step 4 is small and high-leverage; ship it early. Step 5 is mechanical but touches many files.
- **5 → 6** (Result before hoist) — once call sites handle errors exhaustively, the hoist becomes a structural change with no behavior change. Safer than reordering.
- **6 → 7** (hoist before reCAPTCHA) — reCAPTCHA needs to live somewhere stable; hoist defines the canonical mount.
- **7 → 8** (reCAPTCHA before DID) — DID has no reCAPTCHA equivalent, but if reCAPTCHA is still inline elsewhere, the port shape is wrong for DID.

## 2.4 What this is NOT

- **Not a rewrite of server-side auth.** `require-session`, session cookie management, the `(dashboard)/layout.tsx` session gate stay.
- **Not coupled to the loading-paradigm follow-up (post-roadmap-followups.md § 4a).** Settings-page SSR caching, `router.refresh()` → SWR mutation, etc. are separate. They overlap (auth state is part of the loading paradigm), but solving them together is too big for one design.
- **Not a hot fix.** PR #515 is the point fix for Bugs 1 + 2; this spec is the next-three-PR-cycles plan.
- **Not premature DID migration.** Step 8 is *prepared for* in Steps 1–7, not done in them. AT Proto OAuth lands when the team decides to, against a contract that's already DID-shaped.

## 2.5 Open questions

1. ~~**Port location.**~~ **Resolved** in PR #517 — landed at `packages/core/ports/auth-port.ts`, matching the existing port convention. No new workspace package.

2. ~~**`whenReady()` timeout default.**~~ **Resolved** in PR #517 — 10s default, overridable per call. `whenReady` returns `Result<AuthState, AuthError>` (not a rejection on timeout) for design consistency with the rest of the port.

3. **Adapter swap mid-session.** Can the adapter change while a session is live? (E.g., user signs in with phone via Firebase, then we migrate them to DID without re-auth.) Step 8 design dependency — flag it now so the adapter API doesn't preclude it. **Still open.**

4. ~~**`signIn` API uniformity across adapters.**~~ **Resolved** in PR #517 — `SignInOptions` / `SignInResult` / `ConfirmSignInOptions` are discriminated unions over `method`. Today only `'firebase-phone'`; `'did-oauth'` lands cleanly as a new variant in Step 8 without breaking the existing call sites.

5. **The 4a loading-paradigm overlap.** Auth-hydration UX (skeleton vs. blank vs. SSR-rendered) is part of 4a's scope. The auth port already exposes hydration state via the `hydrating` variant of `AuthState`, so 4a's eventual SWR-style data loading can key off it via `state.status === 'hydrating'` without inventing yet another `loading` flag. **Open for the 4a design**, but unblocked from the auth side.
