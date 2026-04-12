# Authentication Architecture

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
| **Creator** (dashboard) | Magic link (email) | Optional, via profile settings | Post-onboarding |
| **Replier** (new) | Phone OTP | ✅ Required (it *is* the auth) | Before first reply |
| **Replier** (returning, has phone) | Skip OTP | Already collected | Automatic |
| **Replier** (authenticated via email, no phone) | Already auth'd | Prompted to add phone | Before reply |

## Core Components

### AuthService (`services/auth-service.ts`)

Single abstraction over Firebase Auth. All client-side auth calls go through this interface:

- `signInWithPhoneNumber()` — Replier OTP flow
- `sendMagicLink()` / `signInWithMagicLink()` — Creator email flow
- `signInWithCustomToken()` — Custom token flows (e.g., dev login)

**Rule:** No component may import raw Firebase Auth functions. All auth operations go through `AuthService`.

### LoginWidget (`components/features/user/LoginWidget.tsx`)

Unified login UI presenting both phone OTP and email magic link options. The default view shows phone input with a "Use email instead" toggle.

**Post-login redirect:** After successful OTP or magic link verification, the widget uses `window.location.href` (full page navigation) — **not** `router.push()`. This is critical because `router.push` does a client-side RSC fetch that can race with cookie availability, especially in PWA standalone mode, causing a redirect loop where the server-side dashboard layout rejects the not-yet-available `__session` cookie.

**Redirect validation:** The `?redirect=` query parameter only accepts relative paths (`/dashboard`, `/onboard`). Absolute URLs are rejected to prevent open redirects.

**Redirect decision tree:**
- Existing user with handle → `/dashboard` (or valid `?redirect=` param)
- Existing user without handle → `/onboard`
- New user → inline replier info form → `/dashboard`

### Embed Flow (TwoDots with `isEmbed`)

The embed uses the same `ReplyDot` + `AuthGate` components with `isEmbed={true}`. Auth is handled via popup (see "Embedded Widget Auth" section above) rather than inline reCAPTCHA + OTP, avoiding cross-origin iframe restrictions.

### FirebaseAuthProvider (`components/auth/FirebaseAuthProvider.tsx`)

React context providing `user`, `authService`, `authenticatedApi`, and `logout` to the component tree. The `authenticatedApi` instance is created here with a `TokenProvider` backed by `authService.currentUser`.

## Phone Number Storage

Phone numbers are stored **only in Firebase Auth** (never in Firestore). For ad targeting or exports, use `admin.auth().listUsers()` server-side batch jobs. This keeps PII out of client-accessible Firestore security rules.

## Phone OTP Verification (On-Site)

The on-site flow uses `confirmationResult.confirm(code)` as a single atomic operation. This handles both new phone numbers (creates an account) and existing ones (signs into the existing account) without branching logic.

**Anonymous users:** Anonymous Firebase Auth accounts may exist for Storage upload permissions on public prompt pages. The `onIdTokenChanged` listener in `FirebaseAuthProvider` skips session cookie creation for anonymous users to prevent redirect loops (no Firestore profile → dashboard rejects → login → loop). When an anonymous user completes phone OTP, `LoginWidget` attempts `linkWithCredential` to upgrade the account; if the phone already belongs to another account, it falls back to `confirmationResult.confirm()` and abandons the anonymous account.

**`claim-replies` endpoint:** Still available at `POST /users/claim-replies` for migrating replies from embed flows or other scenarios where replies may be submitted under a temporary UID.

## Session Management

### Server-side (`lib/api/session-management.ts`)
- `ensureSessionCookie()` creates an `httpOnly` session cookie from a Firebase ID token
- Cookie name: `__session` (required by Firebase Hosting)
- Duration: 5 days (`SESSION_DURATION_SECONDS` in `lib/constants.ts`)
- `Secure` flag set only for HTTPS (allows HTTP on localhost/local network)
- `SameSite: lax` prevents cross-site cookie leakage
- Session creation (`POST /auth/session`) and deletion (`DELETE /auth/session`) both enforce CSRF via `verifyOrigin()`

### Client-side session sync (`FirebaseAuthProvider`)
- An `onIdTokenChanged` listener calls `POST /auth/session` whenever Firebase refreshes the ID token, keeping the `__session` cookie alive
- Anonymous users are excluded from session sync to prevent redirect loops
- LoginWidget also calls `POST /auth/session` explicitly during the OTP/magic-link flow — both calls are idempotent

### Protection chain
1. **Middleware** (`middleware.ts`) — fast short-circuit: redirects to `/login` if `__session` cookie is missing on protected routes (`/dashboard`, `/onboard`)
2. **Dashboard layout** (`app/(dashboard)/layout.tsx`) — verifies cookie signature with Firebase Admin SDK, checks user profile exists and has a handle
3. **Focus layout** (`app/(focus)/layout.tsx`) — same cookie verification for `/onboard`, `/prompts/new`
4. **API routes** — `getAuthenticatedUid()` checks Bearer header first, then `__session` cookie

### Server-side Auth (`lib/api/auth-helper.ts`)
- `getAuthenticatedUid()` checks `Authorization: Bearer` header first, then `__session` cookie
- Used by all protected API routes

## Embedded Widget Auth

The embeddable widget uses a **popup** strategy to avoid third-party cookie and reCAPTCHA issues in cross-origin iframes:

1. Widget renders in iframe on external site
2. If auth is needed, opens a popup to `voxpop.com/login?mode=popup&origin=...`
3. User completes phone OTP or magic link in the popup
4. Popup sends the Firebase ID token back to the iframe via `postMessage`
5. The token is passed **directly** to the submission callback (not via React state) to avoid the state race condition where `setBearerToken` hasn't re-rendered yet

For the embed flow, a one-shot `authenticatedApi` is created from the direct token rather than using the context-provided instance.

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

The `FirebaseAuthProvider` creates an `authenticatedApi` instance backed by Firebase Auth. When migrating to DID-based auth (AT Protocol), implement a new `TokenProvider` that returns DID credentials — no other code changes needed.

### Embed Flow Exception

In the embed/iframe flow, tokens arrive via `postMessage` from a popup window — not from Firebase Auth on the current page. For this case, create a one-shot `authenticatedApi` with the direct token:

```typescript
const embedApi = createAuthenticatedApi({ getToken: async () => popupToken });
```

## reCAPTCHA Initialization

The invisible reCAPTCHA verifier is **eagerly initialized** in `TwoDotsLayout` (not in `AuthGate`) so the Google reCAPTCHA script loads in the background while the user is listening or recording. The verifier is shared via `TwoDotsAuthContext` and consumed by `AuthGate` when the user reaches the phone auth step.

This avoids a noticeable delay between entering a phone number and receiving the OTP, since the reCAPTCHA script (~200KB) would otherwise need to load on-demand.

**Key files:**
- `TwoDotsLayout.tsx` — creates `RecaptchaVerifier` on mount, stores in context
- `TwoDotsAuthContext.tsx` — holds `recaptchaRef` and `recaptchaReady` state
- `AuthGate.tsx` — consumes `recaptchaRef` from context (no local initialization)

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
