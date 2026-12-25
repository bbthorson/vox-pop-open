---
status: active
last_validated: 2026-11-22
---

# Authentication Architecture

> **Current state (validated 2026-10-09).** There is no Firebase anywhere in
> the auth path. The BFF (`apps/vox-pop-api`) is the only session issuer: it
> signs Ed25519 session JWTs and rotating refresh tokens
> (`apps/vox-pop-api/src/lib/auth/session-jwt.ts`), and phone OTP is **Twilio
> Verify behind the BFF** (`/api/v1/auth/otp/{send,verify}`,
> `apps/vox-pop-api/src/adapters/inbound/rest/auth-otp.ts`).
>
> - **Creators** sign in to the dashboard with **AT Protocol OAuth only**
>   (`BlueskyLoginWidget`). Phone/SMS is not a sign-in method for creators; a
>   number can be *linked* to an existing account from Settings.
> - **Repliers** verify by phone OTP on apps/public, or sign in with AT Protocol
>   instead (decided 2026-11-01, built 2026-11-02; see
>   [Replier AT Protocol sign-in](#replier-at-protocol-sign-in)). Either way
>   they hold the same short-lived responder-audience session JWT.
> - Client code talks to one contract, `AuthPort`
>   ([`packages/web-auth/ports/auth-port.ts`](../packages/web-auth/ports/auth-port.ts)),
>   implemented by exactly three adapters in `packages/web-auth/lib/auth/`:
>   `session-token-adapter.ts`, `http-otp-adapter.ts`, `stub-adapter.ts`
>   (see [Core Components](#core-components)). There is no
>   `FirebaseAuthAdapter`, no reCAPTCHA, and no `DidAuthAdapter` class — DID
>   login is a `signIn({ method: 'did-oauth' })` on the session-token path.
>
> **History, briefly.** The port + adapter pattern landed in 2026-06 (PR #517)
> with a `FirebaseAuthAdapter`; identity phase 2 (2026-08-08) replaced Firebase
> sessions with BFF-issued JWTs, and the credential collapse (2026-08-12,
> [`archive/auth-credential-collapse.md`](archive/auth-credential-collapse.md))
> left one credential per audience. Sections below that still name Firebase do
> so as history and say so.

> **See also** (sibling tier-1 / tier-2 docs):
>
> - [`specs/data-separation.md`](data-separation.md) § people enrichment —
>   tier classification: identity *primitives* (canonical user record,
>   AT-Proto OAuth writes) are Tier-1 (Antiphony); identity
>   *service* (people / phone-merge / CRM) is Tier-2, served by the BFF
>   at `/api/v1/people/*` (formerly the standalone `apps/relationships/`,
>   folded in 2026-07-25).
> - [`specs/archive/people-enrichment-split.md`](archive/people-enrichment-split.md) —
>   data design for the people-enrichment split (CRM
>   notes, identity-merge state, `personId = "${viewerUid}_${targetUid}"`
>   shape).
> - [`specs/archive/people-lexicon-prior-art.md`](archive/people-lexicon-prior-art.md) —
>   AT-Protocol lexicon design (`com.voxpop.people.contact` record
>   type + `com.voxpop.people.*` RPC namespace) for the
>   people surface.
> - [`specs/drafts/auth-passkeys.md`](drafts/auth-passkeys.md) —
>   passkey implementation plan. Re-derived against the port (B.6): the
>   passkey *client* flow is a `{ method: 'passkey' }` `SignInOptions`
>   variant on `AuthPort`; the backend (simplewebauthn endpoints) is
>   port-independent. Still no code lands.
> - [`specs/archive/4c-atproto-prompts.md`](archive/4c-atproto-prompts.md) — AT-Proto
>   OAuth flow that writes identity into Antiphony system
>   endpoints; will swap to a `DidAuthAdapter` against `AuthPort` in
>   Step 8 of the migration.

## Overview

All client-side authentication flows go through the `AuthPort` contract (`packages/web-auth/ports/auth-port.ts`), so surfaces differ only in which adapter is in scope. apps/mobile does not use the web port; it holds its own session JWT + refresh pair against the same BFF.

## Identity & Lite Users

*   **Phone numbers are identifiers of convenience**, not identity anchors. They can be recycled by carriers.
*   **Lite Users:** Repliers who authenticate via phone OTP but haven't completed onboarding (no handle, no profile). They hold a real BFF-issued session, not an anonymous one — there are no anonymous users. (Until identity phase 2 this was a Firebase Auth account.)
*   **Claiming Replies:** The `POST /users/claim-replies` endpoint exists for migrating replies from embed flows or other scenarios where replies may be submitted under a temporary UID.
*   **Future:** Plan to support email as a primary identity anchor for resilience against phone recycling.

## Auth Strategy Matrix

| User Type | Method | Phone Collection | When |
|:---|:---|:---|:---|
| **Creator** (dashboard) | AT Protocol OAuth (Bluesky or any ATmosphere account); magic link removed 2026-06, phone sign-in removed with Firebase | Optional — linked from Settings, never a sign-in method | Before first action |
| **Replier** (new) | Phone OTP | ✅ Required (it *is* the auth) | Before first reply |
| **Replier** (new, AT Protocol) | AT Protocol OAuth through apps/web's client, redeemed on apps/public | ❌ Not asked for | Before first reply |
| **Replier** (returning, has phone) | Skip OTP | Already collected | Automatic |
| **Replier** (authenticated via email, no phone) | Already auth'd | Prompted to add phone | Before reply |

## Creator Identity (DID-native) and Phone Repliers

This is the active target architecture for the Stream 4 integration:

- **Creator accounts are DID-rooted.** A creator account is always created
  **DID-first** (AT Protocol OAuth; bring-your-own account while there is no
  hosted PDS). A phone number becomes an **optional linked secondary** attribute
  on a creator account — never the entry point. This *inverts* the legacy
  "Phone OTP for creators" model.
- **Repliers** — phone/SMS OTP, lightweight, private; never
  required to hold an AT Protocol account (preserves broad reply reach). They
  *may* sign in with one instead (below).
- **No UID→DID migration.** Staging databases are reset pre-launch, so creators are DID-keyed from day
  one rather than migrated.
- **No self-hosted PDS for now.** Creators bring their own AT Protocol account at signup.
- **Auth origin.** The popup-capable auth surface (`auth.voxpop.audio`) starts as a
  route/subdomain folded into an existing web product. The `DidAuthAdapter` is the mechanism the creator DID-first flow builds on.

## Core Components

### The `AuthPort` and its three adapters (`packages/web-auth/lib/auth/`)

> **Rewritten 2026-08-22.** This section described `AuthService`, "a single
> abstraction over Firebase Auth". Firebase Auth is gone — identity phase 2
> moved the browser onto BFF-issued tokens, `firebase-admin` is ESLint-banned
> repo-wide, and no `firebase/auth` import survives outside comments recording
> its removal. The abstraction survived the provider; only the name and the
> backing changed.

Every client-side auth call goes through the `AuthPort` interface
(`packages/web-auth/ports/auth-port.ts`). Three adapters implement it, and which
one is in scope is the whole story of a surface's auth posture:

| Adapter | Used by | Credential |
| :--- | :--- | :--- |
| `session-token-adapter.ts` | apps/web creators | The creator-audience **session JWT**, minted server-side by the AT Protocol callback (`apps/web/src/lib/auth/server-login.ts`), carried in the readable `__session` cookie, presented to the BFF as `Authorization: Bearer`. |
| `http-otp-adapter.ts` | apps/public responders | Phone OTP over the BFF's `/api/v1/auth/otp/{send,verify}`. No Firebase Web SDK (~200kB saved). Bot mitigation is server-side: per-IP and per-phone rate limits plus optional Turnstile. There is no reCAPTCHA on any surface. |
| `stub-adapter.ts` | anonymous routes | Answers every read as `signed-out`. A real adapter, not a throwing proxy, so anonymous surfaces render without special-casing. |

> **Turnstile is enforced only when `TURNSTILE_SECRET_KEY` is bound**, in
> production included (`verifyTurnstileToken`, `auth-otp.ts`). It is not bound
> today, so rate limiting (per-IP `auth`, 5/min; per-number, 3/hour) is what
> guards the route. An earlier "fail closed in production" version refused every
> send, because no client could produce a token yet.
>
> The widget is built and also off: `apps/public/src/lib/turnstile.ts` loads
> nothing until the app is built with `NEXT_PUBLIC_TURNSTILE_SITE_KEY`. A
> signed-in creator linking a number skips the check, so apps/web and
> apps/mobile need no widget.
>
> **Turning Turnstile on**, in this order:
>
> 1. In the Cloudflare dashboard, create a Turnstile widget (Managed) for
>    `voxpop.audio`. It gives a site key and a secret key.
> 2. Set `NEXT_PUBLIC_TURNSTILE_SITE_KEY` in `apps/public/.env.production`, add
>    the check to Cloudflare's entry in
>    `apps/public/src/pages/subprocessors.astro`, and deploy apps/public. Request
>    a code on a prompt page and confirm it still arrives.
> 3. Only then bind the secret on the BFF:
>    `npx wrangler secret put TURNSTILE_SECRET_KEY --name vox-pop-api`. Request a
>    code again, and a resend.
>
> Doing 3 before 2 breaks phone sign-in for everyone. Deleting the secret turns
> the check off again at once.
>
> **Client-side classification lives in one place**, `lib/auth/otp-error-classification.ts`,
> shared by both adapters that call these routes. It branches on the envelope's
> `error.code` (which `ApiError` carries) rather than the status alone, because
> `/send` answers 400 for a malformed number, a failed captcha and a Twilio
> rejection alike. The rule: only blame the credential the user typed when the
> server actually blamed it.

**Rule:** no component constructs credentials or Bearer headers itself. Auth
operations go through the port; token handling is a transport concern
(`useAuthenticatedApi()`).

### Creator sign-in (`components/features/user/LoginCard.tsx` → `BlueskyLoginWidget.tsx`)

AT Protocol only. The creator enters a handle; `authAdapter.signIn({ method: 'did-oauth' })`
starts the OAuth redirect (`/api/v1/atproto/authorize-login` → PDS →
`/api/v1/atproto/callback`), and the callback completes the login server-side
(`apps/web/src/lib/auth/server-login.ts`), setting the `__session` cookie. The phone-first
`LoginWidget` it replaced was deleted with Firebase phone auth.

**The OAuth half runs on `@bbthorson/atproto-cf-auth`** in identity mode
(`apps/web/src/lib/atproto/auth.ts`, since 2026-11-22): the library proves which
DID signed in, revokes the OAuth tokens at once (nothing here calls a user's
PDS), and hands the DID to `onSignIn`, which issues Vox Pop's own session. It
serves `client-metadata.json` and both callback paths: `/callback` for the
browser flows, creator and replier, and `/callback/mobile` for apps/mobile, which
always answers with a `voxpop://` deep link. In-flight sign-ins are kept, sealed,
in the BFF's `/api/v1/system/atproto-state/:key`. `@atproto/oauth-client-node`,
its session store and the workerd `redirect: 'error'` shim it needed are gone
(2026-11-22).

**Redirect validation:** the `?redirect=` query parameter only accepts relative paths.
Absolute URLs are rejected to prevent open redirects.

**Post-login routing** is `getRedirectPath` (`apps/web/src/lib/navigation.ts`): a user with
a handle goes to `/` (the dashboard), one without to `/onboard`.

### Auth page shell (`AuthPageLayout`)

The public auth entry pages share one minimalist shell so they stop hand-rolling divergent centered-card chrome:

- `/login` — `LoginCard` (AT Protocol OAuth)
- `/dev-login` — local-dev bypass (signs in as a seeded fixture via `POST /api/auth/dev-login`)

Both live in `(auth)` (they must not require a session; the `(public)` group was deleted from `apps/web` during the apps/public split slim-down) and render inside `components/layout/AuthPageLayout.tsx` (a thin wrapper over `FocusCard` + the skip link). `useLayoutVariant` classifies them as `isLogin` (off the `PUBLIC_STATIC_ROUTES` list, not just `/login`), so `AppLayout` pins them to one viewport (`h-dvh`, no footer) consistently.

> **Shared phone-OTP flow:** the phone-OTP state machine (validate → `signIn` → confirmation handle → `confirmSignIn` → resend cooldown) lives in `usePhoneOtpFlow()` (`packages/web-auth/components/auth/use-phone-otp-flow.ts`), and the country-selector + phone field in `<PhoneInput>` (`packages/web-auth/components/auth/PhoneInput.tsx` — `variant="default"` for the dashboard `<Input>` look, `variant="plain"` for `AuthGate`'s bottom-sheet theme). The consumers are the public-prompt `AuthGate` (apps/public) and adding a number to an existing account from Settings; each keeps only its own post-success orchestration. `sendOtp`/`verifyOtp` return discriminated results so the hook owns no navigation. The shared `formatPhone`/`formatPhoneDisplay` helpers live in `packages/web-auth/lib/phone-format.ts`. The rebuilt `apps/mobile` designs its own phone UI (`apps/mobile/src/components/LinkPhoneCard.tsx`) against the same BFF endpoints rather than sharing these web components.

### Embed Flow (pending-upload redirect)

The embed iframe does not authenticate in place. `ReplyDot` with `isEmbed={true}` skips the auth dance entirely: on submit, it POSTs the recorded blob to `POST /api/v1/audio/upload-pending` (anonymous) and navigates the top frame to `voxpop.audio/@handle/promptId?pending=<id>`. All auth + reply creation runs on our origin from there. See "Embedded Widget Auth" below for the full protocol.

### FirebaseAuthProvider (retired)

The former `FirebaseAuthProvider` React context and its `useAuth()` hook were
removed in 2026-06. Auth state is read via `useAuthState()`, actions via
`useAuthAdapter()`, and the authenticated HTTP client via `useAuthenticatedApi()`.

### AuthAdapterScope (`packages/web-auth/components/auth/auth-adapter-scope.tsx`)

The root-persistent provider for the `AuthPort`. It holds the *current* adapter, read via `useAuthAdapter(): AuthPort` (the action-half: `getToken`/`signIn`/…). State is read via `useAuthState(): AuthState` — a `useSyncExternalStore`-based hook that snapshots `signed-out` on the server/initial-hydration pass (matching the stub the server renders with), so Phase-C consumers migrating their `user`/`loading` reads don't hit SSR↔client hydration mismatches.

- **Root mount** (`app/layout.tsx`): an `<AuthAdapterScope>` defaulting to `stubAuthAdapter`. Because it lives at the root, it survives cross-route-group navigation — unlike the per-route-group `AuthenticatedProviders` mounts, whose unmount/remount was the race that amplified Bug 3.
- **Per-layout injection**: `AuthenticatedProviders` overrides the scope with the session-token adapter. It used to inject `getFirebaseAuthAdapter()` from a `firebase-adapter-instance.ts` module singleton, needed because `onAuthStateChanged` state had to survive a scope remount. The session-token adapter reads a cookie instead, so there is no subscription to preserve and no Firebase chunk to keep out of the bundle.

**End state:** the legacy `FirebaseAuthProvider` has been **retired**. Every
consumer reads from `useAuthState()` / `useAuthAdapter()` /
`useAuthenticatedApi()`, and there is no per-layout provider mount left — so
the remount race is *fully closed*, not merely mitigated.

## Phone Number Storage

> ⚠️ **Corrected 2026-08-22 — the previous text was wrong in a way that matters.**
> It said phone numbers are stored "**only in Firebase Auth** (never in
> Firestore)" and to reach them via `admin.auth().listUsers()`. Firebase Auth is
> gone. Anyone reading that would conclude this PII is not in our database, and
> plan access controls accordingly.

Phone numbers live in **Neon Postgres** on the user identity table, and since
2026-10-23 never in plaintext: `phone_hash` (a keyed HMAC blind index, which
carries the one-number-one-identity unique index) and `phone_ciphertext`
(AES-256-GCM bound to the uid), keys in Worker secrets
(`apps/vox-pop-api/migrations/0015_users_contact_pii_encrypted.sql`,
`apps/vox-pop-api/src/lib/pii-crypto.ts`). Email is stored the same way.

Two consequences worth stating plainly, because the old text implied the
opposite:

- **This is PII in our primary datastore**, not held at arm's length by an
  identity provider. It is subject to the same access review, export, and
  deletion paths as any other column.
- **There are no client-readable security rules protecting it.** Firestore rules
  were the old control and they are gone; the control now is that the BFF is the
  only thing with a database connection, and no route projects the column to a
  client that should not see it. That is a code invariant, so it needs a test,
  not a rule file.
- **It never leaves for Antiphony.** Only the opaque uid is sent as the acting
  actor, and `looksLikePersonalIdentifier` (`apps/vox-pop-api/src/lib/antiphony-client.ts`,
  tested in `antiphony-client.test.ts`) fails the call closed if a phone number or
  email ever reaches that header. See `specs/data-separation.md` § 7.

### Done 2026-10-23: stop storing the number in the clear (noted 2026-08-22)

Built as described below, for `users`; see the paragraph above. Kept for the reasoning.

Worth designing before the user table gets large. Three things to get right, and
the obvious version of this does not work:

**A plain hash is not a control here.** The keyspace is tiny — under 10^10 for
NANP, far fewer once you restrict to allocated NPA-NXX prefixes — so an
unsalted SHA-256 column is enumerable from a laptop in minutes. Per-row salting
is not available to us either, because every real use below needs *lookup by
number*, which a random salt destroys. What does work is a **keyed** digest:
HMAC-SHA256 with a key held outside the database (Worker secret or KMS), so a
Neon dump alone yields nothing without a second breach. Deterministic, so lookup
still works.

**Decide per use case which ones need plaintext.** They differ:

| Use | Needs |
| :--- | :--- |
| OTP login | Nothing stored — Twilio Verify takes the number and returns a verdict. |
| Contact / caller matching (mobile CRM) | Deterministic digest is enough. |
| Telephony routing | Match on inbound `From`; a digest works if we digest the webhook value the same way. |
| Showing a creator the caller's number | Plaintext, so this path decides whether we can drop it entirely. |

**Twilio's role is narrower than "hash it for us."** There is no hashing
primitive; what Twilio offers is *not having to store the number to
authenticate* (Verify owns the OTP lifecycle) and Lookup for validation. The
storage decision stays ours.

Likely shape: an HMAC `phone_digest` column for lookup and dedup, plaintext
either dropped or envelope-encrypted under a KMS key and decrypted only on the
display path. The crux is key management — a key living in the same Neon
instance is theatre — so this is gated on where the key lives, not on the SQL.

## Phone OTP Verification (On-Site)

The on-site flow is `POST /api/v1/auth/otp/send` then `POST /api/v1/auth/otp/verify`; Twilio Verify owns the code lifecycle. A verify for a new number provisions the user and one for a known number signs into it, in one server-side step, so the client does not branch.

**Send failures are classified, not collapsed.** `/send` maps Twilio's error code to `SMS_INVALID_NUMBER`, `SMS_LANDLINE`, `SMS_BLOCKED`, `TOO_MANY_REQUESTS` or `SMS_NOT_CONFIGURED` (`apps/vox-pop-api/src/lib/twilio-verify-errors.ts`), keeping `SMS_SEND_FAILED` only for what it does not recognise. On the client, `classifyOtpError` turns those into `AuthError`s (`sms-undeliverable` is the variant for a landline or a blocked destination), and a generic `internal-error` carries the BFF's `requestId`, which the message catalog shows as a short `Ref`. The full table is in `docs/listener-reply-flow.md`.

**OTP autofill:** The OTP input (`apps/public/src/components/public/OtpInput.tsx`) should declare `autoComplete="one-time-code"` and `inputMode="numeric"`. iOS Safari surfaces the incoming SMS code as a one-tap suggestion above the keyboard; Android Chrome benefits from the same hint. Full WebOTP API integration (Chrome-on-Android auto-fill without a tap) is **not** yet wired — it needs the outgoing SMS body to end with the `@yourdomain.com #123456` origin signature. That body is ours to set now: OTP send is the BFF's `/api/v1/auth/otp/send` over Twilio, not a Firebase phone-auth template, so this is a message-format change rather than a provider-configuration one.

**`claim-replies` endpoint:** Still available at `POST /users/claim-replies` for migrating replies from embed flows or other scenarios where replies may be submitted under a temporary UID.

## Session Management

Identity phase 2 (2026-08-08) replaced the Firebase session cookie with a JWT
the BFF signs itself, and phase 4 (2026-08-09) took the Firebase client SDK out
of apps/mobile. **Firebase is no longer an issuer of anything the BFF accepts.**
Nor is it a directory any more: that last role ended with the Neon migration.
User records live in Postgres and `uid` is now just an opaque identifier whose
values happen to have been minted by Firebase Auth historically — nothing
resolves them against it. Phone numbers moved with them (see Phone Number
Storage above).

`sessionVerifier` takes exactly **one** flavor: the session JWT. The Firebase
ID-token branch is gone along with the per-request `checkRevoked` round trip to
the Firebase Auth backend it paid, and so is the `iam.serviceAccounts.signBlob`
grant behind the custom token that minted mobile's sessions. The opaque `vps_`
branch went in credential-collapse phase 4, taking a Firestore point read off
every authenticated request with it. (An earlier revision of this doc listed apps/embed as a Firebase client
consumer; that was never true — embed ships no Firebase dependency and never
authenticates in the iframe.) See
[`docs/archive/mobile-identity-cutover.md`](../docs/archive/mobile-identity-cutover.md).

### Two credentials, split by what each is *for*

| Credential | Cookie | Issued by | Verified by | Lifetime |
| :-- | :-- | :-- | :-- | :-- |
| **Session JWT** (Ed25519) | `__session`, **readable** | BFF `POST /api/v1/system/auth/session` | apps/web RSC, offline via JWKS; BFF in-process | 15 min |
| **Refresh token** (opaque `vpr_`) | `vp_refresh`, HttpOnly | same endpoint | BFF, by Firestore record | 5 days sliding (30 for a native client) |

**One credential authenticates; the other only buys a replacement.** That is the
whole split, and it is the axis that matters — not HttpOnly-vs-readable, and not
where each is presented.

There were three until credential-collapse phase 4. A `vp_browser_token` cookie
existed because browser JS cannot read an HttpOnly cookie, and it held a
*different* credential — an opaque `vps_` bearer with a 30-day Firestore record.
That divergence is what
[`archive/auth-credential-collapse.md`](archive/auth-credential-collapse.md) existed to close:
two credentials answering "am I signed in?" can disagree, and a disagreement
between the login page and the dashboard is an infinite redirect loop rather than
a wrong answer. Phase 3 made the second cookie a copy of the JWT; phase 4 deleted
it and dropped `HttpOnly` from `__session`, so there is one cookie rather than
two equal ones — equal values can drift, the same value cannot.

**Why a readable access token is a hardening here.** The value browser JS could
read was, until phase 3, good for 30 days against every authenticated route; it
is now good for 15 minutes. What stays HttpOnly is the refresh token, which is
never accepted as an API credential and is the only thing that can mint more.
The XSS that could steal the old readable cookie could impersonate the user for
a month.

The remaining split is the whole design. The RSC gate runs on every protected
page render and cannot afford a lookup, so its credential must be **signed and
verifiable offline**. But offline verification consults no revocation list,
so the JWT's **TTL is its revocation window**, which is why it is 15 minutes and
why a separate, revocable credential exists to renew it.

### One issuer, three roles, two audiences

Every credential above comes from **one function** —
`issueSession(uid, audience)` in `apps/vox-pop-api/src/lib/identity/`. The routes
under `/api/v1/system/auth/*` own validation and status codes; none of them mint
anything. A new sign-in flow calls the issuer rather than growing another route.
This is credential collapse phases 1–2; see
[`archive/auth-credential-collapse.md`](archive/auth-credential-collapse.md).

Underneath, `lib/identity/ports.ts` splits the work into the three things that
actually happen to a credential — **generate**, **check**, **store** — and
`adapters.ts` states which implementation each is bound to. One process does all
three today, with Firebase behind the storage. The split is what keeps "could
storage be something else?" a one-file question; storage is the seam most likely
to move, since nothing about a rotating opaque token wants a document database
and a self-hosting carrier deployment may have no Firebase at all. This is not an
argument for a separate auth service — see
[`archive/auth-credential-collapse.md`](archive/auth-credential-collapse.md) § 6, whose reasoning
is unchanged.

`audience` is the privilege tier, and it sets the whole policy
(`SESSION_POLICY` in `packages/shared/auth-tokens.ts`):

| Audience | `aud` | Surfaces | Access TTL | Refresh |
| :-- | :-- | :-- | :-- | :-- |
| `creator` | `vox-pop-web` | apps/web, apps/mobile | 15 min | sliding — 5 days idle for a browser, **30 for a native client** |
| `responder` | `vox-pop-responder` | apps/public | 12 hours | **none** |

**Idle lifetime follows the client, not the audience.** apps/mobile is a
`creator` and must be — it is the creator app, with the same privileges — but a
phone cannot be told to sign in again as cheaply as a browser can: on mobile
that means the entire web-brokered AT Protocol ceremony. So `SessionClient`
(`'browser' | 'native'`) picks the refresh family's TTL, the value is stored
**on the family record** so rotations preserve it, and `aud` keeps carrying
privilege and nothing else. Encoding the device as a third audience would have
been the first crack in that separation.

A responder gets one short-lived token and no renewal: repeat replying is rare
enough that the session only has to cover a sitting, so there is nothing to
rotate, store, or revoke — and apps/public needs no refresh path. The refresh
store *throws* if asked to open a family for such a tier, so this is enforced
rather than merely intended.

Two verification sites, two accepted sets, and the difference is load-bearing:

- **The BFF** accepts either. It is the origin for all clients, so a responder
  token arriving is routine — `POST /replies` is what one is *for*.
- **apps/web** (`packages/bff-client/session-verifier.ts`) pins `aud` to
  `SESSION_AUDIENCES.creator` **only**. This is the RSC gate; a responder token
  reaching it is either a bug or an escalation attempt, and this single line is
  what stops it.

The tier is fixed at login and stored on the refresh-token record, so a rotation
inherits it. A client cannot rotate its way up a tier by asking, and a record
carrying no recognisable tier is rejected rather than defaulted.

`VerifiedSession.audience` is **total**. It was `SessionAudience | null` for
exactly as long as the opaque `vps_` token existed: that credential went to
creators, to mobile and to responders from a record that distinguished none of
them, so there was no honest tier to report. While the null existed, every tier
gate had to decide what "no tier" meant and the only safe answer was to reject —
which meant no tier gate could be added to a route apps/public reached, since
the same token served both. Phase 4 unblocked that rather than merely tidying
it.

> **The `aud` literals are a wire contract.** `vox-pop-web` is the `aud` on every
> creator session already in circulation. Changing the string invalidates all of
> them at once, at runtime, in a service that deploys separately from the one
> that signs — the exact failure `packages/shared/auth-tokens.ts` exists to make
> checkable. The tidy value loses to the live one.

### Signing keys

The BFF holds an Ed25519 private JWK in `SESSION_JWT_PRIVATE_KEY` and publishes
the public half at `GET /.well-known/jwks.json`. apps/web verifies with
`jose`'s `createRemoteJWKSet`, which caches in-process — steady state is zero
network I/O.

Asymmetric rather than a shared HMAC secret so **rotation is a BFF-only
operation**: set the secret to a JSON array of JWKs, index 0 signs, every entry
is published, and apps/web follows by `kid` with no redeploy. Provisioning and
rotation steps: `docs/local-dev.md`.

With no key configured the BFF generates an ephemeral one at boot (so local dev
needs no config) — and **refuses to boot in production**, because a
per-instance key means users are logged out at random depending on which Cloud
Run instance serves them.

### Where sessions are created and renewed

- **Created** in the AT Protocol callback (`app/api/v1/atproto/callback/route.ts`
  → `lib/auth/server-login.ts`), entirely server-side. A uid goes in; two
  cookies come out. There is no browser step and no `POST /auth/session`.

  **Bound to the initiating browser by a nonce** (added 2026-09-05; since
  2026-11-22 the library's own, the `bsky_auth_nonce` cookie). Authorize mints a
  random value, keeps it with the flow's state and sets it as a short-lived
  HttpOnly `SameSite=Lax` cookie; the callback requires the two to match. Without that, any browser reaching a valid callback URL
  finished the ceremony and took the cookies — login CSRF (RFC 6749 § 10.12),
  where a victim ends up signed in as the attacker and everything they record
  lands in the attacker's inbox. The `connect` mode carries a second,
  independent check: the live session's uid must equal the uid in the state,
  because the state says which account the ceremony was *for* and only the
  session says who is finishing it. apps/mobile is bound instead by its
  `verifier` — its authorize call and its callback are in different cookie
  jars.
- **Renewed** in `proxy.ts`, which is the only place in a Next.js request
  that can both read the incoming credential and set the outgoing one — Server
  Components cannot write cookies. It refreshes when the JWT is within 5 minutes
  of expiry, and **only on top-level document navigations**: Next fires several
  requests per navigation, and refreshing on all of them would spend several
  refresh tokens at once and trip reuse detection.
- **Ended** by `DELETE /api/v1/auth/session`, which revokes the refresh token's
  whole family server-side and then clears both cookies.

Both cookies carry the same 5-day `maxAge`, and **both are rewritten with the
new values on every refresh** — never carried forward.

That rule reads as obvious with one access credential and was not obvious with
two. When there were three cookies for two credentials it produced a
half-signed-in bug in each direction:

- The first cut re-set only the two HttpOnly cookies, reasoning that the opaque
  browser token never went stale. True of the token, false of the *cookie*: a
  creator using the app daily slid `__session` and `vp_refresh` forward
  indefinitely while `vp_browser_token` kept its original login+5d expiry and
  vanished — RSC fully authenticated, every browser `authenticatedApi` call
  anonymous.
- Then phase 3 put the JWT in that cookie, which **inverted** the rule: carrying
  the old value forward would stamp a fresh 5-day `maxAge` onto a token expiring
  in seconds, restoring the same failure invisibly, because the cookie would be
  present and merely useless.

Half-signed-in is worse than signed-out because nothing in the UI announces it.
Phase 4 removed the third cookie, and one cookie cannot desynchronise from
itself.

The browser also gained a renewal path it can reach itself,
`POST /api/v1/auth/session/refresh`, because middleware only refreshes on
document navigations — fine for a 30-day token, not for a 15-minute one in a tab
that never navigates. Callers must single-flight it: concurrent redemptions of
one refresh token are what reuse detection reads as theft.

Cookie name stays `__session` (Firebase Hosting strips every other cookie from
CDN-cached requests). `Secure` follows the request protocol, not `NODE_ENV`, so
local HTTP dev works. `SameSite=lax` is required, not merely chosen — the OAuth
callback is a top-level cross-site redirect, and `strict` would withhold the
cookies on exactly that navigation.

### Refresh-token rotation and reuse detection

Each redemption spends the presented token and issues a successor in the same
**family** (one family = one login). Presenting an already-spent token means
either an attacker is replaying a copy or the client is replaying one the
attacker spent — indistinguishable, and compromising either way — so the whole
family is revoked and both parties must re-authenticate.

The exception is a **30-second grace window**, within which a spent token mints
another sibling instead. Honest clients race (prefetch alongside navigation,
double-clicks, retries), and logging those users out is the self-inflicted
denial of service that pushes teams to abandon rotation altogether.

Storage: `web_refresh_tokens/{sha256(token)}` — the digest, never the token, so
a Firestore export leaks nothing usable. Client access is denied explicitly in
`firestore.rules`; only the Admin SDK touches it.

### Session policy (`packages/bff-client/session-policy.ts`)

One pure function, `decideSession(cookies)`, answers "is this browser's session
usable, and what should we do about it?" — `pass`, `refresh`, or `sign-out`.
Middleware applies it on protected routes *and* on `/login`; consumers never
re-derive the decision.

It is centralised because the alternative shipped and broke. `/` gated on the
15-minute `__session` JWT while `/login` gated on `vp_browser_token`, whose
server-side record lived **30 days**. Whenever the browser token outlived the
refresh chain the two disagreed — and a disagreement between those two pages is
not a wrong answer, it is an **infinite redirect loop**, because both sides
bounce unconditionally and nothing in the cycle counts iterations. It only ended
when the user cleared cookies by hand.

Collapse phase 4 removed the second credential, so the two ends can no longer
read *different* ones. This function is still what stops them disagreeing about
what a given one means, which is the other half of the same failure.

Three properties keep it closed:

- **Validity, not presence.** `__session` carries a 5-day `maxAge` around a
  15-minute token, so a presence check calls a long-dead JWT a credential. The
  policy decodes `exp`.
- **Sign-out clears every cookie, on a redirect response.** Clearing on
  `NextResponse.next()` made delivery depend on Next merging middleware cookies
  through a render-issued redirect; a redirect built in middleware carries its
  own headers. Clearing *everything* mattered most when `vp_browser_token` was
  the cookie the login widget read — leaving it set while bouncing to `/login`
  was the instruction "go there and come straight back". That cookie is gone;
  the rule stands, because a live refresh token under a cleared session is the
  same shape of bug.
- **A refresh is visible to the render that triggered it.** Middleware rewrites
  the forwarded `cookie` header (`request.cookies.set`), so a user returning to
  a lapsed JWT is renewed in place. Previously the new cookie rode out on the
  response while the render read the old one off the request, bouncing every
  such user to `/login` once — which is what fed the loop.

The login widget used to additionally refuse to bounce twice inside 10 seconds
(`sessionStorage`), signing out instead. **That backstop is gone**, removed in
phase 4 along with the second credential that made the loop representable. A
breaker for an unreachable state can only fire spuriously — and firing means
signing out a user who was fine. If a loop ever reappears it will be two gates
disagreeing about *one* credential, which is a different bug in a different
place; do not restore this.

### Protection chain
1. **Middleware** (`proxy.ts`) — applies `decideSession`: refreshes a
   renewable session in place, redirects to `/login` with every cookie cleared
   when it is not renewable, otherwise passes through. Refresh is restricted to
   document navigations, so a lapsed 15-minute JWT does not bounce a soft
   navigation — an RSC fetch whose session is merely stale falls through to the
   render rather than being redirected.
2. **Dashboard layout** (`app/(dashboard)/layout.tsx`) — verifies the JWT via
   `sessionVerifier` (`packages/bff-client/session-verifier.ts`); checks the user
   profile exists and has a handle
3. **Focus layout** (`app/(focus)/layout.tsx`) — same verification for
   `/onboard`, `/prompts/new`
4. **API routes** — same-origin Next API routes verify sessions/origin directly
   (previously wrapped by the retired `getAuthenticatedUid()` helper).

### Server-side Auth (retired `packages/bff-client/auth-helper.ts` + verifier)
- Historically, `getAuthenticatedUid()` in the retired
  `packages/bff-client/auth-helper.ts` used `Authorization: Bearer` when one was
  presented and the `__session` cookie when none was. **A presented bearer was
  conclusive**: a failed one returned null rather than falling back.

  It did fall through until collapse phase 4, and had to — the browser attached
  an **opaque** `vps_` token that only the BFF could resolve, so rejecting on the
  unverifiable half would have rejected a request the cookie authenticated
  perfectly well. The fall-through was never free: it meant a request explicitly
  presenting a bad credential could still be authenticated by ambient cookie
  authority, which is not a property you want from a header the caller chose to
  send.
- There is deliberately **no emulator branch** in the verifier. The old Firebase
  implementation skipped signature validation locally because the Auth emulator
  signs with a dummy key; we sign our own tokens even in dev, so dev and prod
  run identical code and a signature bug cannot hide until deploy.

## Cross-Origin Topology

The frontend surfaces (`inbox.voxpop.audio`, and apps/public at `voxpop.audio`) route their calls to the Hono BFF (`api.voxpop.audio`). The BFF acts as the single gateway that maps auth sessions and forwards PII-free requests to the externalized Antiphony service (`api.antiphony.dev`).

### Tokens & Identity in Flight

| Mechanism | Issued by | Used by | Lifetime |
| :-- | :-- | :-- | :-- |
| Session JWT (`__session`) | BFF, Ed25519-signed (host-only on `inbox.voxpop.audio`, `SameSite=lax`, **readable**) | Dashboard RSC session checks; forwarded by `serverProxy`; read by browser JS for its own Bearer header | 15 min, refreshed by middleware or `POST /api/v1/auth/session/refresh` |
| Responder JWT | BFF `POST /api/v1/auth/otp/verify` | apps/public browser calls to the BFF | 12h, no renewal — re-verify by OTP |
| Native session JWT + refresh token | BFF `POST /api/v1/system/auth/session` with `client: 'native'` | **apps/mobile** — bearer on its calls, refresh token in the body of its own renewals | access 15 min; refresh family **30d idle**, sliding, revocable |
| Signed service-auth JWT | The BFF, per request: ES256 with the app DID's key (`APP_DID_SIGNING_KEY`, a Worker secret; public half in `did:web:did.voxpop.audio`'s DID document) | BFF-to-Antiphony request auth (`Authorization: Bearer <jwt>`), `iss` the app DID, `aud` Antiphony's | Seconds, one operation (`apps/vox-pop-api/src/lib/antiphony-service-auth.ts`) |

### The BFF ↔ Antiphony Bridge

The BFF acts as an identity seam that prevents user PII from crossing over to the Antiphony core platform:

1. **Client to BFF**: The client hits `api.voxpop.audio` with a Vox Pop session JWT (creator or responder audience) — **the only credential the BFF accepts**, from every client, since collapse phase 4. `sessionVerifier` verifies it in-process against the cached key ring, with no I/O, and resolves the caller's opaque user id (`uid`).
2. **BFF to Antiphony**: The BFF calls `api.antiphony.dev` over HTTP. It authorizes each request with a short-lived JWT it signs with the app DID's key (`APP_DID_SIGNING_KEY`); Antiphony holds only the public half, read from the app DID document. This replaced the static `ANTIPHONY_SERVICE_TOKEN` on 2026-12-03 (#1166), which nothing reads now:
   - `Authorization: Bearer <signed service-auth JWT>`
   It passes the user's PII-free identity via custom headers:
   - `X-Antiphony-Acting-Actor: <uid>` (the opaque Vox Pop uid; historically a Firebase Auth uid)
   - `X-Antiphony-Acting-Actor-Did: <did>` (optional, if the user has completed AT-Protocol OAuth handle linking)
3. **Antiphony Verification**: Antiphony verifies the JWT against the tenant's DID key, maps it to the `originAppId` (`vox-pop`) and verifies that the acting user is permitted to perform the action. The canonical post record is written with the anonymous actor ID and `originAppId` tenancy attribution.

### Surface map

| Surface | Auth | Notes |
| :-- | :-- | :-- |
| **Dashboard RSC** (server-side) | `__session` session JWT via `verifySessionCookie()` | Cookie is host-only on `inbox.voxpop.audio`. RSC reads it directly and verifies it offline against the BFF's JWKS; cross-origin fetches to `api.voxpop.audio` forward it as Bearer. Not HttpOnly — browser JS reads the same cookie. |
| **Web client** (browser) | `Authorization: Bearer <session JWT>` to BFF | Read from the readable `__session` cookie — the same one RSC verifies (collapse phase 4); no client SDK since identity phase 1. Renews itself via `POST /api/v1/auth/session/refresh`, single-flighted. |
| **Public capture** (apps/public) | `Authorization: Bearer <responder JWT>` to BFF | 12-hour responder-audience token in `localStorage`; **no refresh token** — a responder session covers a sitting, and expiry means re-verify by OTP (collapse phase 3). |
| **Mobile** (Expo native) | `Authorization: Bearer <session JWT>` to BFF | Bearer-only; no cookies. CORS does not apply to native fetches. Obtained by redeeming the AT-Proto handoff code (identity phase 4). Renews itself against `POST /api/v1/auth/session/refresh` through a **single-flight mutex** — concurrent redemptions on resume would read as theft and burn the family. Its refresh family lives 30 days idle, not the browser's 5 (collapse phase 3c). |
| **Embed** (third-party iframe) | Anonymous upload, then redirect to public capture | Capture runs on apps/public (`voxpop.audio`) where the user authenticates top-frame. |
| **Self-hosters** | Pluggable auth in Hono BFF | Self-hosters deploy their own BFF with their own app DID and signing key, registered as a tenant on their Antiphony instance. |

## Embedded Widget Auth — pending-upload + top-frame redirect

The embeddable widget **never authenticates inside the iframe**. Recording happens in the iframe; everything after handoff runs on the public capture surface (apps/public at the apex, `voxpop.audio`) as the top-level page.

1. Widget renders in an iframe on a third-party site (served from `embed.voxpop.audio`).
2. User records audio — no auth required.
3. On "Accept", iframe POSTs the blob to the BFF's pending upload endpoint. This endpoint is unauthenticated but rate-limited and capped.
4. The BFF stages the audio in R2 and registers a pending upload row (`pending_uploads`).
5. Iframe navigates the top frame to `voxpop.audio/@handle/promptId?pending={pendingId}`.
6. Top-frame prompt page reads `?pending=...` and prompts the user to verify their phone number or DID.
7. User completes auth directly on `voxpop.audio` (no popup, no postMessage).
8. Post-auth, the page calls `POST /api/v1/replies` with `{ parentPostId, pendingUploadId }` to create the reply post.

### Why not popup/postMessage?

Earlier iterations used a popup flow (`?mode=popup`) with `window.opener.postMessage`. That approach was removed because:

- Popup blockers are aggressive on mobile and in some desktop configurations.
- Safari ITP partitions 3rd-party cookies, breaking session cookies cross-origin (the original failure was with Firebase session cookies).
- reCAPTCHA (used at the time) refused to render cleanly in cross-origin iframes.
- The multi-window state model (token via postMessage, merged state via context) was complex and race-prone.

Pending-upload + redirect sidesteps all of these: the only cross-origin surface is a single unauthenticated POST; auth state lives only on `voxpop.audio` as top-level.

### Abuse surface on `POST /api/v1/audio/upload-pending`

- Unauthenticated — rate-limited by IP (`RATE_LIMITS.sensitive`, 5/hr).
- MIME allowlist and size bounds match the authenticated `/audio/upload` (shared `lib/audio-validation.ts`), plus a size floor for zero-length recordings.
- `promptId` (an Antiphony post id) must resolve to a real post; random POSTs fail before storage write.
- Pending records bound to `promptId` at write time; binding later refuses a mismatch.
- 10-minute TTL caps how long any upload occupies storage.
- `ipHash` (SHA-256, truncated) is retained for forensics without storing the raw IP.

Accepted risk: anyone with a `?pending=...` URL can bind the upload to their own authenticated uid. Mitigated by UUID-shaped ids + 10-minute TTL. If abuse shows up, add IP-scope binding on reply submission.

### TTL cleanup

`pending_uploads` rows carry an expiry; the BFF's TTL sweep
(`apps/vox-pop-api/src/lib/ttl-sweep.ts`, on the Worker's cron) deletes expired rows
together with their staged R2 objects.

## Client-Side Token Handling

### Layered API Client Architecture

Token handling is a **transport concern, not a component concern**. Two API clients serve different roles:

| Client | Import | Auth | Retry | Use For |
|--------|--------|------|-------|---------|
| `api` | `@/lib/api/client` | None | No | Public endpoints, embed flows, dev/internal routes |
| `authenticatedApi` | `useAuthenticatedApi()` | Auto Bearer | 401 → refresh + retry | All authenticated API calls |

```
  Component Layer (ReplyDot, AuthGate, etc.)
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
- **Read live state from the port** (`authPort.getState()`), not a React state snapshot, in async paths. The `authenticatedApi` handles this internally.
- **`api` stays auth-agnostic** — it is the future XRPC transport layer. No auth assumptions.
- For cases that need a raw token string (e.g., postMessage to popup windows), use `authenticatedApi.getToken()`.

### TokenProvider Interface

`authenticatedApi` is decoupled from any auth provider via a `TokenProvider` interface:

```typescript
interface TokenProvider {
    getToken: (forceRefresh?: boolean) => Promise<string | null>;
}
```

The authenticated HTTP client is obtained via `useAuthenticatedApi()`, whose `TokenProvider` is backed by the in-scope adapter's `getToken` (the session JWT on apps/web, the responder JWT on apps/public).

### Typed Errors: `Result<T, AuthError>` + the message catalog

The legacy `getToken(): Promise<string | null>` overloads a silent `null` across four distinct meanings (not signed in / hydrating / refresh failed / lost mid-call). The canonical `AuthPort` (`packages/web-auth/ports/auth-port.ts`) replaces it with `getToken(): Promise<Result<string, AuthError>>` — failure is part of the signature, and every variant is a typed `AuthError` discriminated by `code`.

User-facing copy for those errors has a single source of truth: **`packages/web-auth/lib/auth/auth-error-messages.ts`**. `describeAuthError(error: AuthError) → { message, recovery }` switches exhaustively on `code` (and on `which` for `invalid-credential`). The `never`-assignment in its `default` branch is a **compile-time canary**: adding a new `AuthError` variant without a copy + recovery mapping fails the build. The `recovery` hint (`'sign-in' | 'refresh' | 'wait' | 'contact-support'`) lets a surface pick the right affordance. This collapses the previously-fragmented inline strings ("Authentication not ready", "Session expired…", etc.) into one map.

**Status:**
- ✅ Contract (`AuthPort`, `Result`, `AuthError`) — `packages/web-auth/ports/auth-port.ts`.
- ✅ Adapters returning `Result` — `session-token-adapter.ts`, `http-otp-adapter.ts`, `stub-adapter.ts`.
- ✅ Message catalog — `auth-error-messages.ts`; apps/web consumers (`AuthGate`, the dashboard error boundary) source their auth copy from it.
- ✅ All call sites read the `Result`-returning `getToken` from the injected adapter (via `useAuthAdapter()` / `useAuthenticatedApi()`); the legacy `Promise<string | null>` provider shape is gone.

> **brand-ui boundary:** the portable `ReplyDot` (`packages/brand-ui`) keeps its own inline strings — that package takes no `@vox-pop/core`/apps-web dependency (see `packages/brand-ui/src/ports.ts`), so it can't (and shouldn't) consume this catalog.

## reCAPTCHA (removed)

There is no reCAPTCHA on any surface. It was an `AuthPort` responsibility
(`getRecaptchaVerifier()`) while phone auth ran on Firebase, and left the port when
Firebase phone auth was removed from apps/web and apps/mobile. Bot mitigation for
`/api/v1/auth/otp/send` is server-side: rate limits plus optional Turnstile (see
[Core Components](#core-components)).

## Country Code Support

Phone inputs use the `CountryCodeSelect` component with support for multiple international country codes.

## Dev/Test Authentication

- **Dev login:** `POST /api/auth/dev-login` — signs in as one of two seeded fixtures and issues the full credential set through the same `completeServerLogin` path as a real login (emulators only; requires the BFF to be running, since it is the issuer)
- **E2E login:** `POST /api/auth/e2e-login` — the same, for an arbitrary `{ uid }`, left **unonboarded** (a profile whose handle is empty) so a Playwright spec can assert the `/onboard` redirect (NODE_ENV development/test only)

Neither holds credentials or database access of its own. Both provision the
fixture identity through the BFF's `POST /api/v1/system/dev/users` (system-auth
plus an independent `VOXPOP_LOCAL_DEV` gate) and then mint through
`completeServerLogin` — the same call the AT Protocol callback makes. That
sameness is deliberate: e2e-login used to return a Firebase **custom token**,
which nothing had been able to redeem since identity phase 2 removed the
exchange, and a harness authenticating differently from production is how auth
bugs stay invisible. See `docs/archive/tech-debt-resolved-2026H2.md` § 8 (Firestore access in apps/web).

## Organizations & Auth Tiers

### Auth Model

| Account Type | Primary Auth | Email Required? | Org Context |
|-------------|-------------|----------------|-------------|
| Personal (replier) | Phone SMS OTP | No (optional for recovery) | None — `currentOrg: null` |
| Personal (creator) | AT Protocol OAuth | No (optional) | None — owns prompts directly |
| Org member | Phone or Email | Only if org requires | `currentOrg: orgId` |
| Org admin/owner | Phone or Email | Yes (billing, invites) | `currentOrg: orgId` |

### Content Ownership

Prompts and replies are Antiphony posts. Org-scoped prompts are **not built**: the
`orgId` post facet is never written or queryable (see `docs/tech-debt.md` § Org-scoped
prompts). Today every prompt is owned by its creator's uid.

### Org Membership

- **Source of truth**: the `organization_members` table in Postgres (`org_id`, `uid`, `role`),
  read and written by `apps/vox-pop-api/src/adapters/outbound/postgres/organizations-dependencies.ts`.
  Routes check the caller's role against it.
- **No denormalized copy.** The Firestore-era `users.orgMemberships` map, the Firebase custom
  claims and `org-membership-sync.ts` are gone: "every org this user belongs to" is one join.
- **Session claim**: the session JWT can carry `currentOrg` (`SessionJwtClaims` in
  `apps/vox-pop-api/src/lib/auth/session-jwt.ts`) as the active-org hint; it is a hint, not an
  authorization.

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
> [`packages/web-auth/ports/auth-port.ts`](../packages/web-auth/ports/auth-port.ts).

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

### `DidAuthAdapter` for AT-Proto login — ✅ shipped (PR #552, 2026-06-02), since folded away

> **2026-10-09:** there is no `DidAuthAdapter` class today. AT-Proto login is the
> `did-oauth` sign-in method on the session-token path, and the Firebase adapter it
> coexisted with is deleted. The text below is the 2026-06 history.

The `DidAuthAdapter` implements `AuthPort` (the "Step 8" the port was shaped
for). Because consumers depend on the port (not on `FirebaseAuthAdapter`),
AT-Proto login is an **adapter swap** — not a component rewrite — and it
coexists with `FirebaseAuthAdapter`. It reuses the **existing OAuth
handshake** (`authorize`/`callback`/`client-metadata.json`,
`@atproto/oauth-client-node`, DPoP) that
[`specs/archive/4c-atproto-prompts.md`](archive/4c-atproto-prompts.md) built for *publishing*,
then bridges **DID → a Firebase uid** so the existing session + UID machinery
is untouched.

> **Updated by identity phase 2 (2026-08-08).** The bridge originally went
> DID → Firebase **custom token**, which the browser redeemed via
> `signInWithCustomToken`. Phase 1 moved that exchange server-side over
> Identity Toolkit's REST API; phase 2 removed the exchange entirely, because
> the BFF now signs its own session JWT and never needs a Firebase ID token.
> The custom-token mint is **gone entirely**: identity phase 4 took the Firebase
> client SDK off the handset, leaving nothing on any device able to redeem one.
> apps/mobile's login now ends at the handoff-code exchange, which hands back
> the session JWT pair directly (collapse phase 3c).

### Embed port as a `Pick<>` of the canonical port

`packages/brand-ui`'s `AuthProvider` interface (used by `ReplyDot`) can
become `Pick<AuthPort, 'subscribe' | 'getState' | 'getToken'>` — the read +
token surface the iframe needs (sign-in happens on the host domain after
the embed-redirect handoff). Keeping it a `Pick<>` rather than optional
methods on the full port keeps apps/web call sites null-check-free. Blocked
on brand-ui taking a `@vox-pop/core` dependency, which the carve-out
currently avoids.

### Open questions

- **Adapter swap mid-session.** Can the adapter change while a session is
  live (e.g. phone-via-Firebase → DID without re-auth)? A `DidAuthAdapter`
  design dependency — flagged so the adapter API doesn't preclude it.
- **4a loading-paradigm overlap.** Auth-hydration UX (skeleton vs. blank
  vs. SSR-rendered) is part of the separate 4a loading-paradigm work. The
  port already exposes hydration via `state.status === 'hydrating'`, so 4a
  can key off it without inventing another `loading` flag.

## Replier AT Protocol sign-in

Decided 2026-11-01 ([`organizations.md`](organizations.md) § 5, "Reply spaces"),
built 2026-11-02. A replier on apps/public can prove who they are with their AT
Protocol account instead of an SMS code. Unverified replies stay disallowed: a
replier signs in one way or the other.

1. `AuthGate` (`apps/public/src/components/public/AuthGate.tsx`) stages the
   recording at `POST /api/v1/audio/upload-pending`, because the page is about to
   be left, and keeps a fresh verifier in `sessionStorage`
   (`apps/public/src/lib/atproto-responder.ts`).
2. It form-POSTs `{handle, verifier, returnTo}` to apps/web's
   `/api/v1/atproto/authorize-responder`. A top-level navigation, so no CORS and
   no verifier in a URL. The ceremony uses **apps/web's own OAuth client**: one
   client metadata document, one callback PDSes know. apps/public has none.
3. The callback (`mode: 'login-responder'`) finds or creates the user for the DID
   (`/system/atproto/signin`), parks the uid under a one-time code
   (`PUT /system/atproto-handoff/responder/:code`, table
   `atproto_responder_handoffs`), and redirects to the prompt page with
   `#atproto_code=` in the fragment. `returnTo` must be a prompt path, and the
   origin is always `PUBLIC_BASE_URL`.
4. apps/public redeems the code with its verifier at the public
   `POST /api/v1/auth/atproto/responder`, which mints the same responder session
   `/auth/otp/verify` does, and the page's `?pending=` flow submits the reply.

The verifier binds the code to the browser that started (the nonce cookie can't:
it lives on apps/web's origin). The flow is started unbound
(`bindToBrowser: false`) with the verifier in its sealed context
(`apps/web/src/lib/atproto/auth.ts`). The reply's `authorDid` comes from the uid's
linked DID, as it always has (`apps/vox-pop-api/src/lib/acting-identity.ts`).
The reply is still kept by the prompt's authority. The responder session carries
no `did` claim, so this door never satisfies an admin gate.

Not built: hearing your own reply after sending it, and AT Protocol sign-in on
`/account`.
