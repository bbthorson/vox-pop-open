---
status: draft
last_validated: 2026-07-16
---

# Passkey Authentication — Implementation Plan

> ⚠️ **Retarget before implementing (noted 2026-08-22).** This plan was written
> against `apps/core-api`, which was **deleted in Stream 4 E2 (2026-07-14)**.
> Every "new file in `apps/core-api/...`", every env var "on `apps/core-api`",
> and the rate-limit bucket table below all mean **`apps/vox-pop-api`** now —
> the BFF is the only API deployable. The design is unaffected; only the
> destination moved. Nothing here has been rewritten, because a plan nobody has
> committed to is not worth a mechanical sweep — but do not start typing from it
> without doing that substitution first.
>
> **Status:** Plan, no code yet. Reviewed by user before implementation begins.
> **Owner:** Phase E of the HTML5/PWA roadmap (after Phases A, B, D shipped).
> **Scope:** Web only. Mobile (Expo) deferred.
>
> **Re-derived against `AuthPort` (2026-05-30 — Phase B.6 of the auth
> finalization).** The original draft wired the passkey *client* flow
> through the legacy `useAuth()` / `signInWithCustomToken` /
> `FirebaseAuthProvider` plumbing. With the typed auth port now landed
> ([`packages/web-auth/ports/auth-port.ts`](../../packages/web-auth/ports/auth-port.ts),
> see [`auth-architecture.md`](../auth-architecture.md)), passkey
> **sign-in** is re-expressed as a `SignInOptions` variant on the port —
> see [§ Client integration against the `AuthPort`](#client-integration-against-the-authport).
> The **backend** design (§§ 3–11: simplewebauthn, the four
> `/auth/passkey/*` endpoints, the Firestore model) is unchanged — it's
> independent of the client auth port. Still no code lands; this just
> keeps the draft buildable against the current architecture.

---

## 1. Goal

Let creators sign in with a passkey (WebAuthn discoverable credential) instead of receiving an SMS OTP. Passkey is an *accelerator* — the existing phone-OTP and email-magic-link flows remain available as fallback. New users still onboard via phone/email; passkeys are opt-in from Settings after first sign-in.

**Success criterion:** A returning creator on a device with a registered passkey can sign in in one OS-prompt biometric tap, no SMS round-trip.

---

## 2. UX surfaces

### Sign-in (`LoginWidget`)
A "Sign in with a passkey" button rendered at the top of the phone-entry step. Click → OS picker shows the user's registered passkeys for this Relying Party → user picks/biometric → signed in. The button is **always shown** when `PublicKeyCredential` is available; the OS handles the "no credentials" case (shows nothing or a "set up a passkey" prompt). The phone-OTP form stays below as the primary on-screen affordance.

Polish follow-up (not in v1): **conditional mediation** — `navigator.credentials.get({ mediation: 'conditional' })` on form-focus, so the phone-number input itself becomes an autofill mediator. Gated on `PublicKeyCredential.isConditionalMediationAvailable()`.

### Setup (`SettingsForm`)
A "Passkeys" section listing the user's registered passkeys (name + created/last-used dates + remove button) and an "Add a passkey on this device" CTA. Default name on creation is a UA-derived hint ("iPhone", "Chrome on Mac"); user can rename.

### Out of scope for v1
- Passkey-first marketing modal / post-login nudge — Settings entry only.
- Cross-device QR-code registration UX (hybrid transport works automatically via the OS; we don't render our own QR).
- Mobile (Expo) registration or sign-in.
- Conditional mediation autofill.
- Account-recovery flow when user loses all passkeys (phone-OTP fallback covers it).

---

## Client integration against the `AuthPort`

> Phase B.6 re-derivation. Supersedes the legacy-`useAuth()`-shaped client
> bits elsewhere in this doc (flagged inline where they appear).

Passkey **sign-in** is a `SignInOptions` variant on the canonical
`AuthPort` — not a bespoke `passkey-service.ts` the component calls, and
not direct `signInWithCustomToken` coupling. The port stays the single
client-side auth surface; passkeys are one more `method`.

### The port additions

```ts
// packages/web-auth/ports/auth-port.ts — extended when the passkey adapter lands
export type SignInOptions =
    | { method: 'firebase-phone'; phoneNumber: string; verifier: RecaptchaVerifierLike }
    | { method: 'passkey'; userVerification?: 'required' | 'preferred' };  // ← new

export type SignInResult =
    | { method: 'firebase-phone'; confirmationId: string }
    | { method: 'passkey' };  // ← new: single-step, no confirm
```

Passkey sign-in is **single-step** — unlike phone-OTP there's no
`confirmSignIn` round-trip (the OS biometric prompt *is* the second
factor). `signIn({ method: 'passkey' })` resolves directly to signed-in,
so the caller never touches `confirmSignIn` for this method.

### What the adapter does (orchestration moves off the component)

`FirebaseAuthAdapter.signIn({ method: 'passkey', ... })` owns the whole
WebAuthn dance the original §§ 6.4 / 8.2 / E.2 put in a component-level
`passkey-service.ts`:

1. `POST /auth/passkey/authenticate/options` → `{ options, challengeId }`.
2. `startAuthentication(options)` — the `@simplewebauthn/browser` call; the OS picker.
3. `POST /auth/passkey/authenticate/verify` → `{ customToken, uid }`.
4. `signInWithCustomToken(customToken)` — **inside the adapter**, against its
   injected Firebase `Auth`. The `onIdTokenChanged` listener (now the
   adapter's, not `FirebaseAuthProvider`'s) flips state to `signed-in` and
   the session-cookie sync runs — same as every other sign-in path.
5. Returns `ok({ method: 'passkey' })`.

No component imports `@simplewebauthn/browser` or calls
`signInWithCustomToken`. `LoginWidget`'s "Sign in with a passkey" button
just calls `auth.signIn({ method: 'passkey' })` (where `auth =
useAuthAdapter()`) and branches on the `Result`.

### Errors → the typed `AuthError` catalog

Passkey failures map onto the existing `AuthError` union (rendered via
`describeAuthError`, see `auth-error-messages.ts`):

| Passkey failure | `AuthError` | Notes |
|---|---|---|
| Verify failed (bad assertion, RP/origin mismatch) | `invalid-credential` `which: 'token'` | server 401 |
| Counter rollback (cloned credential) | `invalid-credential` `which: 'token'` | server 401 + security log |
| Rate-limited (`RATE_LIMITS.auth`) | `rate-limited` | |
| Custom-token mint / network failure | `internal-error` | |
| **User dismissed the OS prompt** (`NotAllowedError`) | **needs a new `cancelled` code** | Not a failure — distinct UX (no error toast). Per the port's "no speculative codes" rule, add `{ code: 'cancelled' }` to `AuthErrorSchema` **when the passkey adapter actually lands**, not before. |

### Registration is NOT on the port

Adding a passkey from Settings happens while the user is **already signed
in** — it doesn't change auth *state*, so it's not a `signIn` variant and
doesn't belong on the `AuthPort` (which models state + token + sign-in
lifecycle). Keep registration as a small Settings-scoped concern: a
`registerPasskey()` helper (the `passkey-service` of the original E.3
plan) that calls `register/options` + `register/verify` directly and
refreshes the list. It acquires its token via `auth.getToken()`, but it's
not a port method.

### Consumer-migration ordering

`LoginWidget` + `SettingsForm` are two of the ~27 `useAuth()` consumers
Phase C migrates onto `useAuthAdapter()`. Passkeys should land **after**
those two are ported (or port them as part of the passkey work) — the
button code above assumes `useAuthAdapter()`, not the legacy `useAuth()`.

---

## 3. Libraries

- **Server:** `@simplewebauthn/server` (latest stable, ~v13). Handles attestation parsing, challenge verification, counter validation. Used in production by Cloudflare, GitHub Sponsors, others.
- **Browser:** `@simplewebauthn/browser`. Thin wrapper over `navigator.credentials.create` / `.get` that handles base64url ↔ ArrayBuffer encoding.

Why not roll our own: WebAuthn parsing has a long tail of edge cases (origin checks, attestation formats, RPID hash validation, counter rollback detection). simplewebauthn has the hours.

---

## 4. Configuration

Two new env vars on `apps/core-api`:

| Var | Dev default | Prod | Purpose |
|---|---|---|---|
| `WEBAUTHN_RP_ID` | `localhost` | `voxpop.com` *(needs confirmation)* | Relying Party ID. **Bound permanently** to credentials — changing it invalidates every registered passkey. |
| `WEBAUTHN_RP_NAME` | `Vox Pop (dev)` | `Vox Pop` | Display name shown in the OS passkey UI. Safe to change anytime. |

`WEBAUTHN_RP_ID` derivation rules:
- Must be a registrable suffix of the origin's hostname (eTLD+1 or any parent).
- For `app.voxpop.com`, valid RP IDs are `app.voxpop.com` or `voxpop.com`. Using the apex lets passkeys be portable across subdomains (e.g. `embeds.voxpop.com`); using the subdomain isolates them.
- **Default the prod choice to the apex** (`voxpop.com`) unless we explicitly want isolation between subdomains.

Allowed origin(s) for verification: derived from `ALLOWED_ORIGINS` (already exists in `app.ts`). The simplewebauthn `verifyAuthenticationResponse` accepts an array — we pass all `ALLOWED_ORIGINS` entries.

---

## 5. Firestore data model

### `users/{uid}/passkeys/{credentialId}` (subcollection)

```ts
{
  // Document ID = base64url-encoded credential ID for direct lookup
  credentialId: string;          // base64url, also doc ID
  publicKey: string;             // base64url, COSE-encoded public key from simplewebauthn
  counter: number;               // monotonic signature counter; rollback indicates cloned credential
  transports: string[];          // ['internal', 'hybrid', 'usb', 'nfc', 'ble']; hints to browser at auth time
  deviceType: 'singleDevice' | 'multiDevice'; // multiDevice = passkey, singleDevice = hardware key
  backedUp: boolean;             // true for iCloud Keychain / Google Password Manager passkeys
  name: string;                  // user-facing label; default = UA hint, editable
  createdAt: Timestamp;
  lastUsedAt: Timestamp;
}
```

**Why subcollection under user:** scoped lookups by UID for the Settings list; auto-cascades on user delete.

**Index needs:** none — all reads are by UID + doc ID OR by collection-group on `credentialId` for the sign-in flow (see § 7.2).

**Collection-group index required:** yes — sign-in resolves an unknown UID from credential ID alone. Add a single-field collection-group index on `credentialId` (Firestore auto-creates one for the doc ID, so this is free).

### `passkeyChallenges/{challengeId}` (root collection)

```ts
{
  challenge: string;             // base64url, same as doc ID; used to look up + verify
  userId: string | null;         // set for registration (must match viewerUid on verify); null for sign-in
  type: 'register' | 'authenticate';
  expiresAt: Timestamp;          // TTL field — Firestore TTL policy auto-deletes
  createdAt: Timestamp;
}
```

**Why a root collection (not under user):** sign-in challenges aren't tied to a user yet (we don't know who's signing in until they finish).

**TTL:** 5 minutes (`expiresAt`). Configure a Firestore TTL policy on `expiresAt` so expired challenges are auto-deleted by the platform — no cron needed.

**Why store at all (vs HMAC-signed challenges in a cookie):** simpler, easier to audit replay attempts. The write cost is one document per sign-in attempt, deleted within 5 minutes; cheap.

---

## 6. Backend endpoints

All four mount under `/api/v1/auth/passkey/`. Implemented in new file `apps/core-api/src/adapters/inbound/rest/auth-passkey.ts`, wired in `apps/core-api/src/app.ts`.

### 6.1 `POST /api/v1/auth/passkey/register/options`
**Auth:** `requireAuth()` — user must already be signed in (via phone or magic link) to register a passkey.
**Rate limit:** `RATE_LIMITS.write` (matches profile-mutation endpoints).

**Request:**
```ts
{}  // body ignored; UA hint comes from User-Agent header server-side
```

**Response (200):**
```ts
{
  options: PublicKeyCredentialCreationOptionsJSON;  // from simplewebauthn
  challengeId: string;  // base64url, also stored server-side; client echoes back on verify
}
```

**Server work:**
1. Look up user's existing passkeys to populate `excludeCredentials` (prevents double-registering the same authenticator).
2. Call `generateRegistrationOptions({ rpName, rpID, userName: uid, userID: uidBytes, excludeCredentials, authenticatorSelection: { residentKey: 'required', userVerification: 'preferred' } })`.
3. Store `{ challenge, userId: uid, type: 'register', expiresAt: now + 5min }` in `passkeyChallenges`.
4. Return options to client.

`residentKey: 'required'` is what makes the credential discoverable (= a passkey, not just a hardware key). Required for our discoverable sign-in flow.

### 6.2 `POST /api/v1/auth/passkey/register/verify`
**Auth:** `requireAuth()`.
**Rate limit:** `RATE_LIMITS.write`.

**Request:**
```ts
{
  challengeId: string;
  response: RegistrationResponseJSON;  // from navigator.credentials.create()
  name?: string;                       // user-supplied label, default = UA hint
}
```

**Response (200):**
```ts
{ ok: true, credentialId: string, name: string }
```

**Server work:**
1. Look up challenge by ID; assert exists, not expired, `type === 'register'`, `userId === viewerUid`.
2. Call `verifyRegistrationResponse({ response, expectedChallenge: challenge, expectedOrigin: ALLOWED_ORIGINS, expectedRPID: rpID })`.
3. Assert `verification.verified === true`.
4. Persist credential: write to `users/{uid}/passkeys/{credentialId}` with public key, counter (0), transports, device type, backed-up flag, name.
5. Delete the challenge document (don't wait for TTL).
6. Return success.

**Error cases:** 400 if challenge missing/expired/wrong-type, 400 if `verified !== true`, 409 if credential ID already exists (already registered).

### 6.3 `POST /api/v1/auth/passkey/authenticate/options`
**Auth:** none. This *is* the auth flow.
**Rate limit:** `RATE_LIMITS.read` (it's a GET-shaped operation, cheap to call).

**Request:** `{}`

**Response (200):**
```ts
{
  options: PublicKeyCredentialRequestOptionsJSON;
  challengeId: string;
}
```

**Server work:**
1. Call `generateAuthenticationOptions({ rpID, userVerification: 'preferred', allowCredentials: [] })`.
2. Empty `allowCredentials` = discoverable credentials = OS picker shows all passkeys for this RP.
3. Store `{ challenge, userId: null, type: 'authenticate', expiresAt: now + 5min }`.
4. Return options.

### 6.4 `POST /api/v1/auth/passkey/authenticate/verify`
**Auth:** none.
**Rate limit:** `RATE_LIMITS.auth` *(new bucket — see § 9)*.

**Request:**
```ts
{
  challengeId: string;
  response: AuthenticationResponseJSON;
}
```

**Response (200):**
```ts
{
  ok: true,
  customToken: string,  // Firebase Admin custom token
  uid: string,
}
```

**Server work:**
1. Look up challenge by ID; assert exists, not expired, `type === 'authenticate'`.
2. Resolve credential: `response.response.userHandle` carries the UID we set during registration (`userID` field). Use it to look up `users/{uid}/passkeys/{credentialId}`. **Verify the credential ID in the response matches the stored doc ID** — defends against UID spoofing.
3. Call `verifyAuthenticationResponse({ response, expectedChallenge, expectedOrigin, expectedRPID, authenticator: { credentialID, credentialPublicKey, counter, transports } })`.
4. Assert `verification.verified === true` AND `verification.authenticationInfo.newCounter > stored.counter` (counter rollback = cloned credential = reject and log security event).
5. Update stored credential: `counter = newCounter`, `lastUsedAt = now`.
6. Delete the challenge document.
7. Mint a Firebase custom token: `getAdminAuth().createCustomToken(uid)`.
8. Return `{ ok: true, customToken, uid }`.

**Client follow-up:** the **`FirebaseAuthAdapter` (not the component)** completes sign-in — it calls `signInWithCustomToken(customToken)` against its injected `Auth`, which triggers `onIdTokenChanged` → `/auth/session` cookie creation, same as every other path. Callers see only `auth.signIn({ method: 'passkey' })` resolving to `ok`. See [§ Client integration against the `AuthPort`](#client-integration-against-the-authport) — this supersedes the original "component calls `signInWithCustomToken`" framing.

**Error cases:** 400 challenge invalid, 401 verification failed, 401 counter rollback detected (log loud).

---

## 7. Shared codecs (`packages/shared`)

New file `packages/shared/api-codecs/passkey-codecs.ts`. Exports Zod schemas for all four endpoints' request/response types. Re-exported from `packages/shared/api-codecs/index.ts`.

The simplewebauthn types (`PublicKeyCredentialCreationOptionsJSON`, etc.) are exported by `@simplewebauthn/types` (a peer package). The codecs can either:

**Option A (recommended):** Type the `options` field as `z.unknown()` (server-generated, client passes through to the browser without inspection). Trust the JSON contract.

**Option B:** Mirror the simplewebauthn types as Zod schemas. Defensive but high-maintenance — every simplewebauthn version bump risks drift.

Use Option A. We're not validating the options on the client; the browser does that.

---

## 8. Flow walkthroughs

### 8.1 Registration
```
Settings.tsx                Client passkey-service                core-api                          Firestore
     │                              │                                  │                                  │
     ├─ "Add a passkey" click ─────►│                                  │                                  │
     │                              ├─ POST /register/options ────────►│                                  │
     │                              │                                  ├─ get user's passkeys (excludeCreds)
     │                              │                                  ├─ generateRegistrationOptions()  │
     │                              │                                  ├─ write passkeyChallenges/{ch}  ──►
     │                              │◄────── { options, challengeId } ─┤                                  │
     │                              │                                  │                                  │
     │                              ├─ startRegistration(options)      │                                  │
     │                              │   (browser shows OS prompt)      │                                  │
     │                              │                                  │                                  │
     │                              ├─ POST /register/verify ─────────►│                                  │
     │                              │   { challengeId, response }      │                                  │
     │                              │                                  ├─ get challenge, assert valid     │
     │                              │                                  ├─ verifyRegistrationResponse()    │
     │                              │                                  ├─ write users/{uid}/passkeys/{id} ►
     │                              │                                  ├─ delete passkeyChallenges/{ch}  ─►
     │                              │◄── { ok, credentialId, name } ───┤                                  │
     │◄── refresh passkey list ─────┤                                  │                                  │
```

### 8.2 Sign-in (discoverable)
```
LoginWidget                 Client passkey-service                core-api                          Firestore                  Firebase Auth
     │                              │                                  │                                  │                          │
     ├─ "Sign in with passkey" ────►│                                  │                                  │                          │
     │                              ├─ POST /authenticate/options ───►│                                  │                          │
     │                              │                                  ├─ generateAuthenticationOptions() │                          │
     │                              │                                  ├─ write passkeyChallenges/{ch} ──►                          │
     │                              │◄────── { options, challengeId } ─┤                                  │                          │
     │                              │                                  │                                  │                          │
     │                              ├─ startAuthentication(options)    │                                  │                          │
     │                              │   (OS picker)                    │                                  │                          │
     │                              │                                  │                                  │                          │
     │                              ├─ POST /authenticate/verify ────►│                                  │                          │
     │                              │   { challengeId, response }      │                                  │                          │
     │                              │                                  ├─ get challenge, assert valid     │                          │
     │                              │                                  ├─ resolve uid from userHandle     │                          │
     │                              │                                  ├─ get users/{uid}/passkeys/{id} ──►                          │
     │                              │                                  ├─ verifyAuthenticationResponse()  │                          │
     │                              │                                  ├─ counter check                   │                          │
     │                              │                                  ├─ update counter + lastUsedAt ────►                          │
     │                              │                                  ├─ delete challenge ───────────────►                          │
     │                              │                                  ├─ createCustomToken(uid) ─────────┼─────────────────────────►│
     │                              │◄──── { ok, customToken, uid } ───┤                                  │                          │
     │                              ├─ signInWithCustomToken(token) ───┼──────────────────────────────────┼─────────────────────────►│
     │                              │                                  │                                  │     onIdTokenChanged ◄───┤
     │◄─── FirebaseAuthProvider redirects to dashboard, session cookie set via /auth/session                                          │
```

---

> **Post-re-derivation note (B.6):** in the sign-in walkthrough (8.2), the
> "Client passkey-service" column is the **`FirebaseAuthAdapter`** —
> `startAuthentication` and `signInWithCustomToken` run *inside*
> `auth.signIn({ method: 'passkey' })`, not in a component. The component
> (`LoginWidget`) only calls the port method and branches on the `Result`.
> In the registration walkthrough (8.1), the column represents the
> Settings-scoped `registerPasskey()` helper, which is **not** a port
> method (the user is already signed in). See [§ Client integration against the `AuthPort`](#client-integration-against-the-authport).

## 9. Rate limiting

Existing buckets in `apps/core-api/src/middleware/rate-limit.ts`: `read`, `write`. We add one:

`RATE_LIMITS.auth`: stricter — 10 requests / IP / 10 minutes. Applied to `authenticate/options` and `authenticate/verify`. Mitigates passkey-enumeration attacks (where an attacker calls `authenticate/options` repeatedly to time-side-channel which credential IDs exist).

Registration endpoints (`register/options`, `register/verify`) use `RATE_LIMITS.write` — per-user (via `requireAuth` UID), not per-IP, since the attack surface is different.

---

## 10. Security considerations

- **Counter rollback** — detected in `verifyAuthenticationResponse`. If `newCounter <= stored.counter`, reject with 401 and log `security.passkey.counter_rollback` event. Indicates a cloned credential.
- **Origin check** — `expectedOrigin` derived from `ALLOWED_ORIGINS`; mismatch in the assertion's `clientDataJSON.origin` causes simplewebauthn to throw, returning 401.
- **RP ID check** — `expectedRPID` ensures the credential was generated for our app, not a phishing site mimicking us.
- **Challenge replay** — challenges are single-use (deleted on successful verify) and TTL-bound. A replayed verify request 5 minutes later returns 400 "challenge expired or invalid."
- **UID spoofing on sign-in** — the response's `userHandle` claims a UID, but we verify the credential ID *also* matches a doc under that UID. An attacker can't sign in as a different user without their actual private key.
- **PII** — credential public keys are not PII; the `name` field is user-supplied free-text and could contain PII (device names). Treated as private (not exposed in any public API).
- **Custom token mint failure** — Firebase Admin's `createCustomToken` can throw on misconfigured service-account keys. Caught and returned as 500; user retries.

---

## 11. Testing

### Backend unit tests (`apps/core-api/src/adapters/inbound/rest/auth-passkey.test.ts`)
- `register/options` with no existing passkeys returns options + challenge stored.
- `register/options` with existing passkeys populates `excludeCredentials`.
- `register/verify` happy path stores credential, deletes challenge.
- `register/verify` rejects expired challenge.
- `register/verify` rejects challenge belonging to a different user.
- `register/verify` rejects duplicate credential ID.
- `authenticate/options` returns options + challenge stored.
- `authenticate/verify` happy path mints custom token.
- `authenticate/verify` rejects counter rollback.
- `authenticate/verify` rejects mismatched credential ID + userHandle.

simplewebauthn ships test fixtures we can use to forge valid assertions.

### Frontend smoke (later, in E.2+):
- Hook handles "user cancelled OS prompt" gracefully (NotAllowedError).
- Hook handles "no passkeys on device" gracefully.
- Settings list re-fetches after add/remove.

---

## 12. Open questions

| # | Question | Owner | Resolves by |
|---|---|---|---|
| 1 | Prod `WEBAUTHN_RP_ID` value — apex `voxpop.com` or subdomain `app.voxpop.com`? | User | Before merging E.1 to master |
| 2 | Allowed origins for verification — current `ALLOWED_ORIGINS` works, but if RP ID is the apex, do we explicitly enumerate `https://voxpop.com` *and* `https://app.voxpop.com`? | User + me | Same |
| 3 | Do we add a Firestore TTL policy on `passkeyChallenges.expiresAt` in the same change, or is that infra-managed elsewhere? | Me | During E.1 implementation |

---

## 13. Out of scope for v1 (deferred)

- Conditional mediation autofill on the phone field
- Cross-device authentication UX (works automatically via hybrid transport; no custom UI)
- Mobile (Expo) parity
- Account-recovery dedicated flow (phone-OTP covers it)
- Bulk passkey export/import
- Admin-side passkey revocation (no admin tooling yet)

---

## 14. File-level work breakdown

### E.1 — Backend (this milestone)
1. `packages/shared/api-codecs/passkey-codecs.ts` — Zod schemas
2. `packages/shared/api-codecs/index.ts` — re-export
3. `packages/shared/types/records.ts` — `PasskeyCredentialRecord`, `PasskeyChallengeRecord` types
4. `apps/core-api/package.json` — add `@simplewebauthn/server`
5. `apps/core-api/src/adapters/outbound/firebase/passkey-service.ts` — Firestore I/O
6. `apps/core-api/src/lib/app-config.ts` — add `getRpId()`, `getRpName()`, `getExpectedOrigins()`
7. `apps/core-api/src/middleware/rate-limit.ts` — add `RATE_LIMITS.auth` bucket
8. `apps/core-api/src/adapters/inbound/rest/auth-passkey.ts` — 4 handlers
9. `apps/core-api/src/app.ts` — mount route
10. `apps/core-api/src/adapters/inbound/rest/auth-passkey.test.ts` — unit tests
11. `apps/core-api/apphosting.yaml` — add `WEBAUTHN_RP_ID`, `WEBAUTHN_RP_NAME` env vars
12. `specs/auth-architecture.md` — note passkey endpoints + custom-token re-use

### E.2 — Frontend service + login button (next milestone)
- `apps/web/package.json` — add `@simplewebauthn/browser`
- `apps/web/src/lib/auth/firebase-adapter.ts` — implement the `{ method: 'passkey' }` `signIn` branch (the WebAuthn `startAuthentication` → verify → `signInWithCustomToken` orchestration; extend `SignInOptions`/`SignInResult` on the port). A thin `passkey-service.ts` helper can hold the `@simplewebauthn/browser` + HTTP glue the adapter calls — but the public surface is `auth.signIn({ method: 'passkey' })`, not a service the component imports.
- `apps/web/src/components/features/user/LoginWidget.tsx` — "Sign in with a passkey" button calling `auth.signIn({ method: 'passkey' })` (`auth = useAuthAdapter()`). Port `LoginWidget` off legacy `useAuth()` first (Phase C).
- Add a `{ code: 'cancelled' }` variant to `AuthErrorSchema` + a `describeAuthError` mapping (user dismissed the OS prompt — the one new error code passkeys genuinely need).

### E.3 — SettingsForm passkey management
- `apps/web/src/components/features/user/SettingsForm.tsx` — add passkeys section
- `apps/web/src/app/api/v1/users/me/passkeys` route OR `apps/core-api/src/adapters/inbound/rest/users-me-passkeys.ts` — list/rename/delete endpoints (decide based on phase-4 carve-out state)

### E.4 — Docs + polish
- `specs/auth-architecture.md` — full passkey section
- Conditional mediation if simple enough

---

## 15. What I'd like you to weigh in on before I write code

1. **RP ID value for prod** (question 1 above). I'll proceed with `WEBAUTHN_RP_ID` defaulting to `localhost` in dev and `voxpop.com` in the env config, but I need your confirmation that the apex domain is the right choice.
2. **Do you want a separate `users-me-passkeys` listing endpoint** for the Settings UI, or is it fine to expand `users-me` itself with a `passkeys` array on the response? My instinct: separate endpoint, so the main `users-me` payload doesn't bloat.
3. **Anything in § 13 (Out of scope) you want pulled into v1?**
4. **Should this plan land as a doc** (commit `specs/auth-passkeys.md` now), or is this scratch we throw away once E.1 ships?
