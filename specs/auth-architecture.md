# Authentication Architecture

> **Status (2026-06-02): Finalization complete.** The client-side auth
> surface has been rebuilt against a typed port + adapter pattern and the
> migration is **done end-to-end**. The canonical contract lives at
> [`packages/core/ports/auth-port.ts`](../packages/core/ports/auth-port.ts)
> (PR #517); the `FirebaseAuthAdapter` + `StubAuthAdapter`, the
> root-mounted `AuthAdapterScope`, the `Result`/`AuthError` message
> catalog, and reCAPTCHA-on-the-port all landed (Steps 2–7). The design
> doc that drove this work was folded into this doc — its rationale into
> [Background](#background-why-the-typed-auth-port-exists), its
> forward-looking parts into [Future Work](#future-work). This is the
> single canonical client-side auth reference.
>
> **Legacy provider retired.** The old `FirebaseAuthProvider` + `useAuth()`
> context is **gone**: every consumer now reads the port via
> `useAuthState()` / `useAuthAdapter()` / `useAuthenticatedApi()`, magic
> link was dropped (phone-OTP only), and the per-layout provider was
> removed — fully closing the cross-route-group remount race. The
> `auth-finalization-plan.md` workplan that sequenced this was retired on
> completion (its reasoning is in git history).
>
> **See also** (sibling tier-1 / tier-2 docs):
>
> - [`specs/data-separation.md`](data-separation.md) § relationships service —
>   tier classification: identity *primitives* (canonical user record,
>   AT-Proto OAuth writes) are tier-1 (`apps/core-api`); identity
>   *service* (people / phone-merge / CRM) is the future tier-2
>   `apps/relationships/`.
> - [`specs/people-enrichment-split.md`](people-enrichment-split.md) —
>   data design for the eventual `apps/relationships/` extraction (CRM
>   notes, identity-merge state, `personId = "${viewerUid}_${targetUid}"`
>   shape). Deferred until `apps/relationships/` is on the near-term
>   roadmap.
> - [`specs/people-lexicon-prior-art.md`](people-lexicon-prior-art.md) —
>   AT-Protocol lexicon design (`com.voxpop.people.contact` record
>   type + `com.voxpop.people.*` RPC namespace) for the eventual
>   `apps/relationships/` surface.
> - [`specs/drafts/auth-passkeys.md`](drafts/auth-passkeys.md) —
>   passkey implementation plan. Re-derived against the port (B.6): the
>   passkey *client* flow is a `{ method: 'passkey' }` `SignInOptions`
>   variant on `AuthPort`; the backend (simplewebauthn endpoints) is
>   port-independent. Still no code lands.
> - [`specs/4c-atproto-prompts.md`](4c-atproto-prompts.md) — AT-Proto
>   OAuth flow that today writes identity into core-api system
>   endpoints; will swap to a `DidAuthAdapter` against `AuthPort` in
>   Step 8 of the migration.

## Overview

All client-side authentication flows are centralized through a single `AuthService` abstraction layer. This ensures consistent behavior across the web app, embeddable widget, and future mobile app.

## Identity & Lite Users

*   **Phone numbers are identifiers of convenience**, not identity anchors. They can be recycled by carriers.
*   **Lite Users:** Repliers who authenticate via phone OTP but haven't completed onboarding (no handle, no profile). They have a real Firebase Auth account — there are no anonymous users.
*   **Claiming Replies:** The `POST /users/claim-replies` endpoint exists for migrating replies from embed flows or other scenarios where replies may be submitted under a temporary UID.
*   **Future:** Plan to support email as a primary identity anchor for resilience against phone recycling.

## Auth Strategy Matrix

| User Type | Method | Phone Collection | When |
|:---|:---|:---|:---|
| **Creator** (dashboard) | Phone OTP (email magic link removed 2026-06) | Required (it *is* the auth) | Before first action |
| **Replier** (new) | Phone OTP | ✅ Required (it *is* the auth) | Before first reply |
| **Replier** (returning, has phone) | Skip OTP | Already collected | Automatic |
| **Replier** (authenticated via email, no phone) | Already auth'd | Prompted to add phone | Before reply |

## Forward decision (2026-06-18): DID-native creators, phone repliers

> **This is a forward-looking pivot, not the current implementation.** Everything
> below this section in this doc describes the *shipped* state (phone-OTP creators,
> AT-Proto login as an adapter swap). That stays accurate until the identity reset
> lands. Anchor: [`architecture.md`](architecture.md) § "Identity — DID-native creators".

- **Creator accounts become DID-rooted.** A creator account is always created
  **DID-first** (AT Protocol OAuth; bring-your-own account while there is no
  hosted PDS). A phone number becomes an **optional linked secondary** attribute
  on a creator account — never the entry point. This *inverts* today's
  "Phone OTP for creators" model in the Auth Strategy Matrix above.
- **Repliers are unchanged** — phone/SMS OTP, lightweight, private; never
  required to hold an AT Protocol account (preserves broad reply reach).
- **No UID→DID migration.** Today's Firestore is treated as **staging** and will
  be reset pre-launch (sole tester — safe), so creators are DID-keyed from day
  one rather than migrated. This obviates the "DID-as-identity migration" future
  work tracked in [`4c-atproto-prompts.md`](4c-atproto-prompts.md).
- **No self-hosted PDS for now.** A managed/rented PDS is the future
  friction-reliever (it would let signup mint a creator DID transparently);
  until then, DID-first means bring-your-own AT Protocol account at signup.
- **Auth origin.** The popup-capable auth surface (`auth.voxpop.…`) starts as a
  route/subdomain folded into an existing web product and graduates to its own
  deployable later (same trigger logic as Plan D). The `DidAuthAdapter` (already
  shipped, see Future Work) is the mechanism the creator DID-first flow builds on.

## Core Components

### AuthService (`services/auth-service.ts`)

Single abstraction over Firebase Auth. All client-side auth calls go through this interface:

- `signInWithPhoneNumber()` — Replier OTP flow (also the creator flow now)
- ~~`sendMagicLink()` / `signInWithMagicLink()`~~ — the creator email flow was **removed 2026-06** (unused; phone OTP covers creators). The orphaned `firebase-email-link` port surface added in #535 was stripped in the same pass. `linkPhone` / `confirmLinkPhone` stay (the Settings link-phone flow).
- `signInWithCustomToken()` — Custom token flows (e.g., dev login)

**Rule:** No component may import raw Firebase Auth functions. All auth operations go through `AuthService`.

### LoginWidget (`components/features/user/LoginWidget.tsx`)

Phone-OTP-only login UI. The former email magic-link path (the "Use email instead" toggle, the verify-on-mount effect, and the `emailSent` step) was **removed 2026-06** as part of the `useAuth` → port migration.

**Post-login redirect:** After successful OTP or magic link verification, the widget uses `window.location.href` (full page navigation) — **not** `router.push()`. This is critical because `router.push` does a client-side RSC fetch that can race with cookie availability, especially in PWA standalone mode, causing a redirect loop where the server-side dashboard layout rejects the not-yet-available `__session` cookie.

**Redirect validation:** The `?redirect=` query parameter only accepts relative paths (`/dashboard`, `/onboard`). Absolute URLs are rejected to prevent open redirects.

**Redirect decision tree:**
- Existing user with handle → `/dashboard` (or valid `?redirect=` param)
- Existing user without handle → `/onboard`
- New user → inline replier info form → `/dashboard`

### Auth page shell (`AuthPageLayout`)

The three public auth entry pages share one minimalist shell so they stop hand-rolling divergent centered-card chrome:

- `/login` — `LoginWidget` (phone OTP + Bluesky OAuth + dev-login button)
- `/dev-login` — emulator custom-token bypass (a single "Login as Dev User" button)
- `/complete-atproto-login` — stateless AT-Proto OAuth callback (spinner → redirect)

All three live in `(auth)` (they must not require a session; the `(public)` group was deleted from `apps/web` during the apps/public split slim-down) and render inside `components/layout/AuthPageLayout.tsx` (a thin wrapper over `FocusCard` + the skip link). `useLayoutVariant` classifies all three as `isLogin` (off the `PUBLIC_STATIC_ROUTES` list, not just `/login`), so `AppLayout` pins them to one viewport (`h-dvh`, no footer) consistently.

> **Shared phone-OTP flow:** the phone-OTP state machine (validate → reCAPTCHA → `signIn` → confirmation handle → `confirmSignIn` → resend cooldown) lives in `usePhoneOtpFlow()` (`apps/web/src/components/auth/use-phone-otp-flow.ts`), and the country-selector + phone field in `<PhoneInput>` (`apps/web/src/components/auth/PhoneInput.tsx` — `variant="default"` for the dashboard `<Input>` look, `variant="plain"` for `AuthGate`'s bottom-sheet theme). Both `LoginWidget` and the public-prompt `AuthGate` consume them; each keeps only its own post-success orchestration (LoginWidget: session + profile lookup + redirect/popup/replier-info; AuthGate: `createSession` + `onAuthenticated`). `sendOtp`/`verifyOtp` return discriminated results so the hook owns no navigation. The shared `formatPhone`/`formatPhoneDisplay` helpers live in `apps/web/src/lib/phone-format.ts`. Mobile (`apps/mobile/app/login.tsx`) is intentionally not on this hook — see `docs/tech-debt.md` § "Phone-OTP flow not shared with mobile".

### Embed Flow (pending-upload redirect)

The embed iframe does not authenticate in place. `ReplyDot` with `isEmbed={true}` skips the auth dance entirely: on submit, it POSTs the recorded blob to `POST /api/v1/uploads/pending` (anonymous) and navigates the top frame to `voxpop.com/@handle/promptId?pending=<id>`. All auth + reply creation runs on our origin from there. See "Embedded Widget Auth" below for the full protocol.

### FirebaseAuthProvider (retired)

The former `components/auth/FirebaseAuthProvider.tsx` React context (which
exposed `user` / `authService` / `authenticatedApi` / `logout` via
`useAuth()`) has been **removed**. Its responsibilities now split across the
`AuthPort` surface: auth state via `useAuthState()`, actions
(`getToken` / `signIn` / `getRecaptchaVerifier`) via `useAuthAdapter()`, and
the authenticated HTTP client via `useAuthenticatedApi()` — all backed by the
module-singleton `FirebaseAuthAdapter` (see `AuthAdapterScope` below).

### AuthAdapterScope (`components/auth/auth-adapter-scope.tsx`)

The root-persistent provider for the `AuthPort`. It holds the *current* adapter, read via `useAuthAdapter(): AuthPort` (the action-half: `getToken`/`signIn`/…). State is read via `useAuthState(): AuthState` — a `useSyncExternalStore`-based hook that snapshots `signed-out` on the server/initial-hydration pass (matching the stub the server renders with), so Phase-C consumers migrating their `user`/`loading` reads don't hit SSR↔client hydration mismatches.

- **Root mount** (`app/layout.tsx`): an `<AuthAdapterScope>` defaulting to the Firebase-free `stubAuthAdapter`. Because it lives at the root, it survives cross-route-group navigation — unlike the per-route-group `AuthenticatedProviders` mounts, whose unmount/remount was the race that amplified Bug 3.
- **Per-layout injection**: `AuthenticatedProviders` overrides the scope with the Firebase adapter from `lib/auth/firebase-adapter-instance.ts` (`getFirebaseAuthAdapter()`). That adapter is a **module singleton**, so its `onAuthStateChanged` subscription + state persist even when the injecting scope remounts.
- **SDK-chunk boundary**: `auth-adapter-scope.tsx` imports only the stub + the port (no Firebase), so the root mount keeps anonymous routes SDK-free (PR #397). The Firebase wiring is reachable only through `AuthenticatedProviders` (an authenticated-only path).

**End state:** the legacy `FirebaseAuthProvider` has been **retired**. Every
consumer reads from `useAuthState()` / `useAuthAdapter()` /
`useAuthenticatedApi()`, and there is no per-layout provider mount left — so
the remount race is *fully closed*, not merely mitigated.

## Phone Number Storage

Phone numbers are stored **only in Firebase Auth** (never in Firestore). For ad targeting or exports, use `admin.auth().listUsers()` server-side batch jobs. This keeps PII out of client-accessible Firestore security rules.

## Phone OTP Verification (On-Site)

The on-site flow uses `confirmationResult.confirm(code)` as a single atomic operation. This handles both new phone numbers (creates an account) and existing ones (signs into the existing account) without branching logic.

**OTP autofill:** The OTP `<Input>` in `LoginWidget.tsx` declares `autoComplete="one-time-code"` and `inputMode="numeric"`. iOS Safari surfaces the incoming SMS code as a one-tap suggestion above the keyboard; Android Chrome benefits from the same hint. Full WebOTP API integration (Chrome-on-Android auto-fill without a tap) is **not** yet wired — it would require the Firebase phone-auth SMS template to embed the `@yourdomain.com #123456` origin signature. Investigate Firebase template customization before scoping that work.

**`claim-replies` endpoint:** Still available at `POST /users/claim-replies` for migrating replies from embed flows or other scenarios where replies may be submitted under a temporary UID.

## Session Management

### Server-side (`lib/api/session-management.ts`)
- `ensureSessionCookie()` creates an `httpOnly` session cookie from a Firebase ID token. As of PR-F3b stage 4, the actual `adminAuth.createSessionCookie(...)` work runs on core-api at `POST /api/v1/system/auth/mint-session-cookie` (system-auth); apps/web's shim is an HTTP client. The route stays on apps/web because the cookie has to be Set-Cookie'd on apps/web's origin — that part is permanent by design.
- Cookie name: `__session` (required by Firebase Hosting)
- Duration: 5 days (`SESSION_DURATION_SECONDS` in `lib/constants.ts`)
- `Secure` flag set only for HTTPS (allows HTTP on localhost/local network)
- `SameSite: lax` prevents cross-site cookie leakage
- Session creation (`POST /auth/session`) and deletion (`DELETE /auth/session`) both enforce CSRF via `verifyOrigin()`

### Client-side session sync (`FirebaseAuthAdapter`)
- An `onIdTokenChanged` listener (in `lib/auth/firebase-adapter.ts`, via `services/auth-service.ts`) calls `POST /auth/session` whenever Firebase refreshes the ID token, keeping the `__session` cookie alive
- LoginWidget also calls `POST /auth/session` explicitly during the phone-OTP flow — both calls are idempotent

### Protection chain
1. **Middleware** (`middleware.ts`) — fast short-circuit: redirects to `/login` if `__session` cookie is missing on protected routes (`/dashboard`, `/onboard`)
2. **Dashboard layout** (`app/(dashboard)/layout.tsx`) — verifies cookie signature via `sessionVerifier` (jose-based, Firebase JWKS — see `lib/auth/session-verifier.ts`); checks user profile exists and has a handle
3. **Focus layout** (`app/(focus)/layout.tsx`) — same cookie verification for `/onboard`, `/prompts/new`
4. **API routes** — `getAuthenticatedUid()` checks Bearer header first, then `__session` cookie

### Server-side Auth (`lib/api/auth-helper.ts`)
- `getAuthenticatedUid()` checks `Authorization: Bearer` header first, then `__session` cookie. Both paths route through `sessionVerifier.verifyToken()` / `sessionVerifier.verifySessionCookie()` (PR-F3b stage 3) — no direct `firebase-admin` dependency.
- Used by all protected API routes

## Cross-Origin Topology

apps/web (`voxpop.phonicfactory.com`) and apps/core-api (`api.phonicfactory.com`) live on sibling subdomains. The shape we landed on:

### Tokens in flight

| Mechanism | Issued by | Used by | Lifetime |
| :-- | :-- | :-- | :-- |
| Firebase ID token (bearer) | Firebase Auth client SDK | `authenticatedApi` for all `/api/v1/*` calls | 1h, auto-refreshed by Firebase |
| `__session` cookie | `POST /api/v1/auth/session` (host-only on `voxpop.phonicfactory.com`, `SameSite=lax`) | apps/web RSC `verifySessionCookie()` gate; also accepted as a bearer-credential value by both backends when forwarded via `Authorization: Bearer` | 5d (Firebase session-cookie default) |

Both [apps/web/src/lib/api/auth-helper.ts](../apps/web/src/lib/api/auth-helper.ts) and [apps/core-api/src/lib/auth/session-verifier.ts](../apps/core-api/src/lib/auth/session-verifier.ts) accept either an ID token or a session cookie value under `Authorization: Bearer <value>`. The cookie sync runs every time Firebase Auth state changes ([apps/web/src/components/auth/FirebaseAuthProvider.tsx](../apps/web/src/components/auth/FirebaseAuthProvider.tsx)).

**Why two mechanisms?** RSC server-side cannot read `Authorization` headers from a `next/navigation` page load — only cookies. So apps/web syncs the bearer-token state into a host-only cookie, which RSC then reads on incoming requests.

**How the cookie travels to core-api.** The `__session` cookie is set without a `Domain` attribute, so it stays scoped to `voxpop.phonicfactory.com` and is never sent to `api.phonicfactory.com` by the browser directly. The cross-origin bridge is **server-side bearer forwarding**: [apps/web/src/lib/api/core-api-fetch.ts](../apps/web/src/lib/api/core-api-fetch.ts) reads the cookie value out of the incoming RSC request and re-wraps it as `Authorization: Bearer <cookie-value>` on the outgoing fetch to core-api. core-api's session-verifier accepts either an ID token or a session-cookie value, so the same code path serves browser-direct bearer (ID token) and RSC-forwarded bearer (cookie value). This keeps the cookie first-party to apps/web and avoids the `SameSite=None` / cross-site cookie complications that came up in earlier embed iterations.

### Surface map

| Surface | Auth | Notes |
| :-- | :-- | :-- |
| **apps/web RSC** (server-side) | `__session` cookie via `verifySessionCookie()` for first-party reads; bearer-forwarding to core-api | Cookie is host-only on `voxpop.phonicfactory.com`. RSC reads it directly; cross-origin fetches to `api.phonicfactory.com` forward the cookie value as `Authorization: Bearer` via `coreApiFetch`. |
| **apps/web client** (browser) | `Authorization: Bearer <firebase-id-token>` to `api.phonicfactory.com` | Standard Firebase Auth flow; bearer is the durable interface. |
| **apps/mobile** (Expo native) | `Authorization: Bearer <firebase-id-token>` to `api.phonicfactory.com` | Bearer-only; no cookies. CORS does not apply to native fetches. |
| **apps/embed** (third-party iframe) | Anonymous via `/uploads/pending`, OR bearer for authenticated replies | Same `api.phonicfactory.com`. |
| **Self-hosters** | Pluggable `TokenVerifier` interface in core-api | Wire Firebase / Auth0 / DID / their own. apps/web is the closed half — they bring their own auth-issuance frontend. |

### Why the design holds

1. **Cookie stays first-party; bearer-forwarding bridges origins.** The `__session` cookie is set with no `Domain` attribute, `Path=/`, `HttpOnly`, `Secure` (when HTTPS), and `SameSite=lax` — so it's host-only on `voxpop.phonicfactory.com` and never leaks to `api.phonicfactory.com` via cookie travel. The cross-origin bridge is `coreApiFetch` in apps/web's RSC layer reading the cookie value and forwarding it as `Authorization: Bearer <cookie>`. This is intentional: a `SameSite=None` + `Domain=.phonicfactory.com` cookie would survive cross-origin XHRs but creates the same ITP / cookie-partitioning headaches that retired the embed popup flow. Forwarding via the Authorization header keeps everything explicit and doesn't depend on browser cookie-policy behavior.
2. **Bearer is the durable contract.** Web (browser), web (RSC, via cookie value forwarded as Bearer for backend-to-backend calls), mobile, and embed all hit core-api with `Authorization: Bearer <something>`. Today it's a Firebase ID token; long term it could be a DID-based JWT (see `specs/4c-atproto-prompts.md`'s "Strategic Alignment Notes"). Swapping the issuer is a `TokenProvider` swap on the client and a `TokenVerifier` swap on the server — the wire contract is unchanged.
3. **One source of truth for the API.** Every `/api/v1/*` route handler lives in core-api except two clusters that **stay on apps/web by design**:
   - **`/api/v1/auth/session`** — per-origin `Set-Cookie` semantics require the cookie to be issued on apps/web's host. PR-F3b stage 4 moved the underlying `adminAuth.createSessionCookie(...)` work to a system-auth endpoint on core-api (`POST /api/v1/system/auth/mint-session-cookie`); apps/web's route is now a thin HTTP client around it.
   - **`/api/v1/atproto/{authorize,callback,client-metadata.json}`** — the OAuth callback URL is PDS-registered to apps/web's origin; moving it would require re-registering with every PDS Vox Pop has connected to. The actual identity writes (disconnect + post-callback bluesky-identity update) ported to core-api system endpoints in PR-F3b stages 2 + 5; the OAuth-flow routes themselves orchestrate via HTTP.

   The public mirror represents the full public API surface; self-hosters wire their own apps/web equivalent and bring their own auth-issuance frontend.

## Embedded Widget Auth — pending-upload + top-frame redirect

The embeddable widget **never authenticates inside the iframe**. Recording happens in the iframe; everything after handoff runs on `voxpop.com` as the top-level page.

1. Widget renders in an iframe on an external site (voxpop.com origin, cross-origin sandbox).
2. User records audio — no auth required.
3. On "Accept", iframe POSTs the blob + `promptId` to `POST /api/v1/uploads/pending`. This endpoint is **unauthenticated** but hardened: rate-limited by IP, MIME allowlist, 25 MB cap, 512 B floor, and the `promptId` must resolve to a live prompt.
4. Server stores the object at `pending/{pendingId}.{ext}` and writes `pending_uploads/{pendingId}` with a 10-minute TTL.
5. Iframe navigates the top frame to `voxpop.com/@handle/promptId?pending={pendingId}` via `window.top.location.href` (user-gesture-backed navigation survives the cross-origin sandbox; `window.open(url, '_top')` is the fallback).
6. Top-frame prompt page reads `?pending=...`, auto-opens the auth sheet.
7. User completes phone OTP on our domain (no popup, no postMessage, no cross-origin reCAPTCHA concerns).
8. Post-auth, the page calls `POST /api/v1/replies` with `{promptId, pendingUploadId}`. Server resolves the pending record (prompt-scope + expiry enforced), creates the reply, and consumes the pending doc.

### Why not popup/postMessage?

Earlier iterations used a popup flow (`?mode=popup`) with `window.opener.postMessage`. That approach was removed because:

- Popup blockers are aggressive on mobile and in some desktop configurations.
- Safari ITP partitions 3rd-party cookies, breaking Firebase session cookies cross-origin.
- reCAPTCHA's domain-key check refuses to render cleanly in cross-origin iframes.
- The multi-window state model (token via postMessage, merged state via context) was complex and race-prone.

Pending-upload + redirect sidesteps all of these: the only cross-origin surface is a single unauthenticated POST; auth state lives only on `voxpop.com` as top-level.

### Abuse surface on `POST /api/v1/uploads/pending`

- Unauthenticated — rate-limited by IP (`RATE_LIMITS.sensitive`, 5/hr).
- Content-type allowlist matches `/uploads/audio`; no reason to be more permissive for anonymous.
- `promptId` must resolve to a live prompt; random POSTs fail before storage write.
- Pending records bound to `promptId` at write time; binding later refuses a mismatch.
- 10-minute TTL caps how long any upload occupies storage.
- `ipHash` (SHA-256, truncated) is retained for forensics without storing the raw IP.

Accepted risk: anyone with a `?pending=...` URL can bind the upload to their own authenticated uid. Mitigated by UUID-shaped ids + 10-minute TTL. If abuse shows up, add IP-scope binding on reply submission.

### TTL cleanup

The `pending_uploads.expiresAt` field is a Firestore Timestamp — add a TTL policy on that field via the Firebase console or `firestore.indexes.json` so Firestore auto-deletes expired docs. Orphaned storage objects are swept by a small scheduled function (Phase 4 follow-up, tracked separately).

## Client-Side Token Handling

### Layered API Client Architecture

Token handling is a **transport concern, not a component concern**. Two API clients serve different roles:

| Client | Import | Auth | Retry | Use For |
|--------|--------|------|-------|---------|
| `api` | `@/lib/api/client` | None | No | Public endpoints, embed flows, dev/internal routes |
| `authenticatedApi` | `useAuth()` context | Auto Bearer | 401 → refresh + retry | All authenticated API calls |

```
  Component Layer (ReplyDot, LoginWidget, etc.)
         │
    ┌────┼──────────────┐
    │    │              │
authenticatedApi   api    serverProxy
 (Bearer+retry)  (public) (SSR, future XRPC)
    │    │              │
    └────┼──────────────┘
         │
     /api/v1/* (backend)
```

### Rules

- **Never manually construct `Authorization: Bearer` headers in components.** Use `authenticatedApi`.
- **Always use `authService.currentUser`** (not React state `user`) for token retrieval in async paths. The `authenticatedApi` handles this internally.
- **`api` stays auth-agnostic** — it is the future XRPC transport layer. No auth assumptions.
- For cases that need a raw token string (e.g., postMessage to popup windows), use `authenticatedApi.getToken()`.

### TokenProvider Interface

`authenticatedApi` is decoupled from Firebase via a `TokenProvider` interface:

```typescript
interface TokenProvider {
    getToken: (forceRefresh?: boolean) => Promise<string | null>;
}
```

The authenticated HTTP client is obtained via `useAuthenticatedApi()`, whose `TokenProvider` is backed by the `FirebaseAuthAdapter`'s `getToken`. When migrating to DID-based auth (AT Protocol), implement a new `AuthPort` adapter (and/or `TokenProvider`) that returns DID credentials — no consumer code changes needed.

### Typed Errors: `Result<T, AuthError>` + the message catalog

The legacy `getToken(): Promise<string | null>` overloads a silent `null` across four distinct meanings (not signed in / hydrating / refresh failed / lost mid-call). The canonical `AuthPort` (`packages/core/ports/auth-port.ts`) replaces it with `getToken(): Promise<Result<string, AuthError>>` — failure is part of the signature, and every variant is a typed `AuthError` discriminated by `code`.

User-facing copy for those errors has a single source of truth: **`apps/web/src/lib/auth/auth-error-messages.ts`**. `describeAuthError(error: AuthError) → { message, recovery }` switches exhaustively on `code` (and on `which` for `invalid-credential`). The `never`-assignment in its `default` branch is a **compile-time canary**: adding a new `AuthError` variant without a copy + recovery mapping fails the build. The `recovery` hint (`'sign-in' | 'refresh' | 'wait' | 'contact-support'`) lets a surface pick the right affordance. This collapses the previously-fragmented inline strings ("Authentication not ready", "Session expired…", etc.) into one map.

**Status:**
- ✅ Contract (`AuthPort`, `Result`, `AuthError`) — `packages/core/ports/auth-port.ts`.
- ✅ Adapters returning `Result` — `firebase-adapter.ts`, `stub-adapter.ts`.
- ✅ Message catalog — `auth-error-messages.ts`; apps/web consumers (`AuthGate`, the dashboard error boundary) source their auth copy from it.
- ✅ All call sites read the `Result`-returning `getToken` from the injected adapter (via `useAuthAdapter()` / `useAuthenticatedApi()`); the legacy `Promise<string | null>` provider shape is gone.

> **embed-ui boundary:** the portable `ReplyDot` (`packages/embed-ui`) keeps its own inline strings — that package takes no `@vox-pop/core`/apps-web dependency (see `packages/embed-ui/src/ports.ts`), so it can't (and shouldn't) consume this catalog.

## reCAPTCHA Initialization

reCAPTCHA is an **`AuthPort` responsibility**, not a public-page concern (Step 7 of the auth finalization). Any surface that needs phone-OTP acquires the verifier through `auth.getRecaptchaVerifier()` (where `auth = useAuthAdapter()`); the adapter owns lazy initialization + caching:

- `FirebaseAuthAdapter.getRecaptchaVerifier()` renders the invisible verifier on first call and caches it (idempotent). It returns the verifier through a `Proxy` that forwards the full Firebase `ApplicationVerifier` surface (including `type: 'recaptcha'`, required by `signInWithPhoneNumber`) while intercepting `clear()` to invalidate the cache so the next call re-renders a fresh one.
- `PublicPrompt` (editorial) warms it on mount via a fire-and-forget `auth.getRecaptchaVerifier()` so the Google script (~200KB) loads in the background while the user listens/records.
- `AuthGate` calls the same idempotent `getRecaptchaVerifier()` when the user submits their phone number, then `auth.signIn({ method: 'firebase-phone', ... })`. Because acquisition is lazy + cached on the adapter, there's **no preload race** — the sheet opening immediately on a `?pending=` embed handoff (Bug 1) just triggers on-demand init.

This replaced the old `TwoDotsAuthContext.recaptchaRef`/`recaptchaReady` plumbing (now removed) and the standalone `initRecaptchaVerifier` calls in `AuthGate`/`PublicPrompt`. `lib/auth/recaptcha-init.ts` remains as an adapter-internal helper (used only by `firebase-adapter-instance.ts`). The embed iframe still never initializes reCAPTCHA — auth happens on our top-level domain after the pending-upload redirect.

> **All phone surfaces are on the port.** `LoginWidget`, `SettingsForm`, and the settings link-phone page now acquire the verifier via `authAdapter.getRecaptchaVerifier()` too — the eager mount-time `RecaptchaVerifier` + `#recaptcha-container` were removed. No surface constructs `RecaptchaVerifier` directly anymore.

## Country Code Support

Phone inputs use the `CountryCodeSelect` component with support for multiple international country codes.

## Dev/Test Authentication

- **Dev login:** `POST /api/auth/dev-login` — Creates a test user and sets session cookie (emulators only)
- **E2E login:** `POST /api/auth/e2e-login` — Auth bypass for Playwright tests (NODE_ENV=test only)

## Organizations & Auth Tiers

### Auth Model

| Account Type | Primary Auth | Email Required? | Org Context |
|-------------|-------------|----------------|-------------|
| Personal (replier) | Phone SMS OTP | No (optional for recovery) | None — `currentOrg: null` |
| Personal (creator) | Phone SMS OTP | No (optional) | None — owns prompts directly |
| Org member | Phone or Email | Only if org requires | `currentOrg: orgId` |
| Org admin/owner | Phone or Email | Yes (billing, invites) | `currentOrg: orgId` |

### Content Ownership

Prompts and replies stay as **root collections**. The `authorId` field is either a userId (personal) or an orgId (org-owned). When creating content in org context, `createdBy` tracks the user who created it.

```typescript
// Personal prompt: authorId = userId, createdBy = undefined
// Org prompt: authorId = orgId, createdBy = userId
```

Firestore rules already check org membership via `exists(organizations/{authorId}/members/{uid})`.

### Org Membership

- **Source of truth**: `organizations/{orgId}/members/{userId}` subcollection
- **Fast lookup**: `users/{userId}.orgMemberships` denormalized map (`{ orgId: role }`)
- **Cloud Function**: `onOrgMembershipChanged` trigger syncs the map + custom claims on every membership write
- **Custom claims**: `{ currentOrg: "orgId" | null, orgs: { "orgId": "role" } }` on Firebase Auth token

### Org API Routes

| Route | Method | Auth | Purpose |
|-------|--------|------|---------|
| `/api/v1/organizations` | POST | authenticated | Create org |
| `/api/v1/organizations/{orgId}` | GET | member+ | Get org details |
| `/api/v1/organizations/{orgId}` | PATCH | admin+ | Update org |
| `/api/v1/organizations/{orgId}/members` | GET | member+ | List members |
| `/api/v1/organizations/{orgId}/members` | POST | admin+ | Add member directly |
| `/api/v1/organizations/{orgId}/members/{userId}` | PATCH | admin+ | Update role |
| `/api/v1/organizations/{orgId}/members/{userId}` | DELETE | admin+ or self | Remove / leave |
| `/api/v1/organizations/{orgId}/invites` | POST | admin+ | Create invite |
| `/api/v1/organizations/{orgId}/invites/{inviteId}` | POST | authenticated | Accept invite |
| `/api/v1/users/switch-org` | POST | authenticated | Switch active org context |

## Background: Why the typed auth port exists

> Folded in from the now-removed `specs/drafts/auth-hardening.md` (B.5 of
> the auth finalization). Kept as the design rationale; the *live* shape is
> documented in the sections above and in the contract at
> [`packages/core/ports/auth-port.ts`](../packages/core/ports/auth-port.ts).

### The failure modes that motivated it

Bugs 1–3 from the post-roadmap follow-ups all traced back to the same
client-side auth design seams:

1. **Silent `null` from `getToken()`** — overloaded across four distinct
   meanings (not signed in / hydrating / refresh failed / lost mid-call).
   Callers couldn't tell which, so error copy + recovery were guesswork.
2. **Aggressive `forceRefresh: true`** on every protected call — a
   200ms–3s token round-trip per action, for no benefit.
3. **Three racing readiness signals** (`loading: boolean`,
   `user: User | null`, `authService.currentUser`) with no single source
   of truth.
4. **Per-route-group `<AuthenticatedProviders>` mounts** → cross-layout
   remount races (Bug 3's amplifier).
5. **Five fragmented user-facing error strings** for three underlying
   causes.
6. **reCAPTCHA filed under public-page UX** rather than auth
   infrastructure.

The port collapses these: a Zod-validated `AuthState` machine (one source
of truth), `Result<T, AuthError>` token retrieval (exhaustive handling,
no silent `null`), opt-in `forceRefresh`, one root-mounted provider with
per-layout adapter injection, a single `AuthError`→copy catalog, and
reCAPTCHA as a port method.

### Design principles it's anchored to

| Principle | What it means for auth |
|---|---|
| **Hexagonal ports + adapters** | The auth contract is a port; Firebase / stub / future DID are interchangeable adapters that satisfy it. |
| **Zod at boundaries** | Auth state + error are Zod-validated discriminated unions, not free-form TS shapes that drift. |
| **Type safety non-negotiable** | No silent `null`; exhaustive matching on state + error variants, enforced by the compiler. |
| **Public-first API** | The surface is shaped like a shippable SDK — small, principled, no internal Firebase handles leaking out. |
| **DID-portable** | The contract anticipates AT-Proto OAuth as a same-shape adapter, not a future refactor. |
| **Embed-portable** | The same port serves Firebase-backed apps/web and the anonymous `apps/embed` flow. |
| **Lazy SDK loading** | Provider hoisting must not regress the ~200kB anonymous-route chunk savings (PR #397). |

## Future Work

> Forward-looking items folded in from `auth-hardening.md`. Not scheduled —
> each ships when the timing's right; none gates "finalized."
>
> **The identity direction is scoped in
> [`specs/drafts/identity-roadmap.md`](drafts/identity-roadmap.md)** — which
> now covers only the **deferred** items: vox-pop-issued `@x.voxpop.audio`
> handles (Phase II) and the org-identity question. The settled parts
> (dropping magic link, AT-Proto login Phase I) shipped and are described
> here.

### `DidAuthAdapter` for AT-Proto login — ✅ shipped (PR #552, 2026-06-02)

The `DidAuthAdapter` implements `AuthPort` (the "Step 8" the port was shaped
for). Because consumers depend on the port (not on `FirebaseAuthAdapter`),
AT-Proto login is an **adapter swap** — not a component rewrite — and it
coexists with `FirebaseAuthAdapter`. It reuses the **existing OAuth
handshake** (`authorize`/`callback`/`client-metadata.json`,
`@atproto/oauth-client-node`, DPoP) that
[`specs/4c-atproto-prompts.md`](4c-atproto-prompts.md) built for *publishing*,
then bridges **DID → a Firebase custom token** so the existing session-cookie
+ UID machinery is untouched. (That custom-token `signIn` variant — deliberately
omitted from the port until it had a consumer — was added with this bridge.)

### Embed port as a `Pick<>` of the canonical port

`packages/embed-ui`'s `AuthProvider` interface (used by `ReplyDot`) can
become `Pick<AuthPort, 'subscribe' | 'getState' | 'getToken'>` — the read +
token surface the iframe needs (sign-in happens on the host domain after
the embed-redirect handoff). Keeping it a `Pick<>` rather than optional
methods on the full port keeps apps/web call sites null-check-free. Blocked
on embed-ui taking a `@vox-pop/core` dependency, which the carve-out
currently avoids.

### Open questions

- **Adapter swap mid-session.** Can the adapter change while a session is
  live (e.g. phone-via-Firebase → DID without re-auth)? A `DidAuthAdapter`
  design dependency — flagged so the adapter API doesn't preclude it.
- **4a loading-paradigm overlap.** Auth-hydration UX (skeleton vs. blank
  vs. SSR-rendered) is part of the separate 4a loading-paradigm work. The
  port already exposes hydration via `state.status === 'hydrating'`, so 4a
  can key off it without inventing another `loading` flag.
