---
status: superseded-in-part
last_validated: 2026-08-12
---

# Decision memo: taking the Firebase client SDK out of apps/mobile

**Status (2026-08-09): EXECUTED.** Written after identity phases 1–3 (#820,
#824, #825) removed the Firebase client SDK from apps/web's browser and moved
creators onto a BFF-signed session JWT — then acted on the same day as **identity
phase 4**. § 5's phases 4–6 were collapsed into one change; see § 6 for what
was done differently from the plan and why.

> ### ⚠️ § 2 was reversed on 2026-08-12 — read this first
>
> **The app now carries the session JWT.** Credential collapse phase 3c moved
> it, so § 2's conclusion ("the session JWT is not the right credential for a
> native app — migrate to `vps_`") no longer describes the system. Everything
> else in this memo still stands, and § 2 is kept unedited below because its
> three objections were correct and are the reason the migration took the shape
> it did. Each was answered rather than overruled:
>
> | § 2 objection | What answered it |
> | :-- | :-- |
> | The JWT's only advantage — offline verification — is useless on a handset | Conceded; still true. The JWT is not carried for its own benefit, but so that "am I signed in?" has **one** answer across every client, which is the whole of [`specs/auth-credential-collapse.md`](../specs/auth-credential-collapse.md) |
> | 15-min TTL + 5-day family ⇒ "a phone unused over a long weekend comes back to a dead session" | The refresh family is **30 days idle** for native clients (`client: 'native'` → `NATIVE_REFRESH_TOKEN_TTL_SECONDS`) — the same number `vps_` gave. Stored per family, so rotations preserve it |
> | Reuse detection is hostile to a client that races on resume; "renewal has no home" | A single-flight refresh mutex in `apps/mobile/src/auth/session-store.ts`, so a resume burst spends **one** refresh token. The BFF's 30s grace window backstops the rest |
>
> The net posture is better than what it replaced, which is the test § 2 should
> be read against: the credential presented on every request drops from a
> **30-day** bearer to a **15-minute** one, and the 30 days moves to a rotating,
> revocable token that authenticates nothing and detects theft.
>
> What § 2 got right and is worth keeping: it named the concurrency problem
> before it was a bug, and that is exactly the piece phase 3c had to build.
>
> **`vps_` no longer exists at all** (collapse phase 4, 2026-08-12). Every
> mechanism § 2 and § 3 reach for is gone with it —
> `POST /system/auth/browser-session`, `POST /auth/otp/revoke`, the
> `otp_sessions` collection, and the verifier branch that accepted the token.
> Read those sections as an argument, not as an index of live endpoints.

**Recommendation (as written, 2026-08-09): migrate now, and migrate to the
opaque `vps_` token — not to the session JWT.** Not after native-screening
parity, not "eventually". The work is at its smallest today and gets
structurally harder with every phase of § 2 capture-all.

---

## 1. What flavor 3 actually costs

The docblock in
[session-verifier.ts:22](../apps/vox-pop-api/src/lib/auth/session-verifier.ts)
says flavor 3 serves "apps/mobile and apps/embed, which still run the Firebase
client SDK." **That is wrong about embed, and it matters.** `apps/embed` has no
Firebase dependency in its `package.json`, never authenticates in the iframe,
and passes `null` for the auth port — its only write is an anonymous
`upload-pending` POST ([ports.ts:29-33](../packages/embed-ui/src/ports.ts)).
The same error is in `specs/auth-architecture.md` § Cross-Origin Topology and §
Surface map. **apps/mobile is the sole consumer of flavor 3.** A credential path
believed to have two constituents has one, which is exactly how a path with no
owner survives review.

What keeping it costs, concretely:

**A per-request round trip to Google on the hot path.** The verifier calls
`verifyIdToken(token, !isUsingEmulator())` — i.e. `checkRevoked: true` in
production. That flag is not free: it forces an additional request to the
Firebase Auth backend to read `tokensValidAfterTime` for the user, on *every
authenticated mobile request*. Compare the alternatives: a `vps_` token costs one
in-project Firestore point read; the session JWT costs zero I/O. Every screen in
the app — inbox, prompts, people, settings, each sync flush — pays that today.

**An ops precondition kept alive for one code path.** `createCustomToken`
requires `iam.serviceAccounts.signBlob` on the Cloud Run runtime SA, and
[system-atproto-signin.ts:53-57](../apps/vox-pop-api/src/adapters/inbound/rest/system-atproto-signin.ts)
already records that since phase 2 a missing role "breaks only apps/mobile
sign-in." That is a live, silent dependency on an IAM binding in a project whose
policy has conditional bindings and a known expired-condition footgun. One
grant, one consumer, no test that would catch its removal.

**An availability coupling that buys nothing.** Mobile's data lives in Firestore
and Antiphony. Its *tokens* live in Firebase Auth. A Firebase Auth incident
takes the app down at the transport layer even when every system holding its
data is healthy — for the sole benefit of a credential exchange we could do
ourselves.

**A testing firewall inside apps/mobile.** vitest runs with no React Native
transform, so any module transitively importing `@react-native-firebase/auth` is
untestable. `apiClient` imports it, so *every service that calls the BFF* is
untestable — which is why `account-wire.ts`, `voicemail-wire.ts`,
`prompt-wire.ts` and `atproto-handoff.ts` exist as split-out "pure halves" whose
file headers each name this exact reason. This is the largest concrete cost, and
it is paid on every new service module, forever. A token read from a store
module is trivially mockable; `auth().currentUser.getIdToken()` is not.

**What migration does *not* buy — be honest about this.** Firebase Auth remains
the user directory: uids are Firebase Auth uids, `createAuthUser` mints them,
phone numbers are bound there. And `google-services.json` plus the
`@react-native-firebase/app` config plugin stay on the device *regardless*,
because FCM push (via `expo-notifications`) needs the FCM sender config
([push.ts § Why expo-notifications](../apps/mobile/src/services/push.ts)). The
prize is two npm dependencies, one native auth SDK, one IAM grant, one verifier
branch, and the test firewall — not "Firebase off the handset."

---

## 2. Is the session JWT the right credential for a native app? No.

The session JWT exists for one property: **offline verification**. apps/web's RSC
gate runs on every protected page render and cannot afford a lookup, so its
credential has to be signed and checkable against a cached JWKS. That is stated
plainly in [session-jwt.ts:25-30](../apps/vox-pop-api/src/lib/auth/session-jwt.ts).

**Nothing in the mobile path verifies anything offline.** Every mobile request
crosses the network to the BFF, which verifies in-process either way. The JWT's
sole advantage is inapplicable, and what comes attached to it is actively wrong
for a phone:

- **15-minute TTL + a 5-day refresh family.** A phone app that sits unused over a
  long weekend comes back to a dead session. Firebase's effectively-unbounded
  refresh persistence is the behavior users expect from a native app, and
  `vps_`'s 30 days is the closest thing we already ship.
- **Reuse detection is hostile to an offline-first client.** Rotation revokes the
  whole family on a replayed token, with a 30-second grace window for honest
  racing clients (`refresh-tokens.ts` § Rotation — the Firebase adapter was deleted in #912; the behaviour now lives in the Postgres port).
  apps/mobile is precisely the racing client: op-sqlite outbox flush, a pull, a
  React Query refetch and a push-token sync can all fire on resume, from a device
  that just changed networks. A grace window tuned for browser prefetch is not a
  design we should bet a resume-from-background path on — and the failure mode is
  a silent forced logout.
- **Renewal has no home.** On web, refresh lives in `middleware.ts` because it is
  "the only place in a Next.js request that can both read the incoming credential
  and set the outgoing one." On a device there is no such chokepoint; we would be
  writing a concurrency-safe refresh mutex in the client by hand.

**`vps_` fits, and most of it is already built.** It is opaque, revocable,
30 days, resolved by one point read, and *every* `requireAuth` route already
accepts it. `POST /api/v1/system/auth/browser-session` mints it.
`POST /api/v1/auth/otp/revoke` destroys it and is documented as safe for any
token flavor. Sign-out becomes a real server-side revocation, which is strictly
better than today (`auth().signOut()` clears the device and leaves the Firebase
session intact server-side).

Two honest costs of `vps_` over a Firebase ID token, and the answers:

1. *A stolen token is good for 30 days instead of 1 hour.* True. But the Firebase
   refresh token sitting in the device's Firebase persistence today is good for
   longer than that and grants the same access, so this is a smaller delta than it
   looks. Mitigate with `expo-secure-store` (Keystore/Keychain-backed) rather than
   AsyncStorage, and with per-device revocation we can actually call.
2. *No auto-refresh means a 401 is terminal.* Correct, and simplifying: the
   force-refresh retry in
   [api-client.ts:81-94](../apps/mobile/src/lib/api-client.ts) and its twin in
   `telephony-client.ts` are deleted, not reimplemented. A 401 means the session
   was revoked or expired, and the right response is to sign out and show the
   login screen.

**Revisit trigger for the JWT:** if the device ever needs to present a credential
to a *second* service that cannot call us to resolve it — realistically, direct
device→Antiphony calls. That is not on any current plan. Until then, a signed
self-contained token on a native client is machinery with no beneficiary.

> **What actually triggered the revisit (2026-08-12).** Not that trigger. The
> reason was the one this memo did not weigh: *two* credentials answering "am I
> signed in?" can disagree, and the disagreement had already shipped as an
> infinite redirect loop on apps/web. Leaving apps/mobile on `vps_` would have
> kept the second credential — and its verifier branch, its Firestore read per
> request, and its 30-day unrevoked records — alive for one client. The
> beneficiary of the JWT on mobile is not mobile; it is the system having one
> answer. See the banner at the top of this file.

---

## 3. What the AT Proto handoff becomes

Less than the current design implies. The web-brokered ceremony —
handle → `authorize-login` → PDS consent in `expo-web-browser` → one-time code
over `voxpop://auth/callback` → `exchange-code` — is **unchanged and stays**.
The verifier is still what secures the deep-link leg against scheme hijacking on
Android, and the reason for brokering through apps/web (it is the origin the PDS
validates against `client-metadata.json`) is untouched by this decision.

Only the last two steps change:

- apps/web's `/api/v1/atproto/callback` stops passing `mintCustomToken: true` to
  `POST /system/atproto/signin`. It takes the `uid` it already gets back and calls
  `POST /system/auth/browser-session` — an endpoint that exists and needs no
  change — then parks the resulting `vps_` token in the handoff store instead of a
  custom token.
- The device's `signInWithAtproto` ends by writing that token to secure storage
  instead of calling `signInWithCustomToken`.

The store's field is literally named `customToken`
([system-atproto-handoff.ts](../apps/vox-pop-api/src/adapters/inbound/rest/system-atproto-handoff.ts));
generalize it to `credential`. Its 2-minute TTL, single-use transaction and
constant-time verifier check all still apply — arguably more comfortably, since
the parked value stops being a bearer-shaped full sign-in credential minted by
`signBlob` and becomes a session we can revoke.

**No new public endpoint is required, and none should be added.** The BFF's
`/system/auth/*` routes are system-auth-only *by design* — "reachable by an end
user, the first would be a sign-in-as-anyone endpoint." apps/web's
`exchange-code` stays the mobile app's public face for the same reason it was
built that way.

Two smaller consequences:

- **Dev login.** `apps/web/src/app/api/auth/dev-login/route.ts` returns a custom
  token in its body specifically so mobile can consume it. It gains a `vps_` in
  the same response (or instead of), and `connectDevAuthEmulator()` /
  `EXPO_PUBLIC_USE_FIREBASE_EMULATOR` disappear from the mobile config entirely.
- **`user.phoneNumber` after linking.** `confirmLinkPhone` currently calls
  `currentUser.reload()` to pick up the number Firebase Auth holds. Post-migration
  it refetches the profile — `linkPhoneToUser` mirrors `phoneNumber` into the
  Firestore user doc, and `ProfileViewSelf` carries the field, so verify
  `GET /users/me` populates it before deleting the reload.

---

## 4. Recommendation: migrate now

Not "after parity." The argument is about direction of difficulty:

**The migration is at its floor today.** Five files import
`@react-native-firebase/auth`: `api-client.ts`, `telephony-client.ts`,
`AuthContext.tsx`, `atproto-login.ts`, `dev-login.ts`. The ~18 `useAuth()` call
sites across screens and hooks read `user?.uid`, truthiness, and one
`phoneNumber` — so if `AuthContext` keeps its shape and swaps
`FirebaseAuthTypes.User` for a local `SessionUser`, **no screen changes at all**.
Server-side, zero new BFF endpoints.

**Parity makes it worse, specifically.** Phase 2 native screening means a
`CallScreeningService` that must answer within a 5-second window, a foreground
service, and background paths that need a credential from outside the React
Native JS context. Every one of those is a new token consumer. Migrating the
credential *under* a live call-interception pipeline — where the failure mode is
a missed call rather than a failed refetch — is strictly harder than migrating it
under an inbox.

**Keeping flavor 3 indefinitely is the option that looks cheapest and isn't.**
Its real cost is not the SDK; it is that a second identity system stays load-bearing
in the login path, the `signBlob` grant stays undeletable, the docs keep drifting
(they already claim a consumer that does not exist), and every future mobile
service module keeps paying the wire-file split to stay testable. It also
undercuts the open-core story: a self-hoster running Antiphony plus their own BFF
should not need a Firebase project to run a native client.

The one argument *for* keeping it — Firebase gives us free refresh, keychain
persistence and short TTLs — is weaker than it sounds. We rebuild almost none of
that: `vps_` has nothing to refresh, secure storage is one Expo module, and the
revocation we gain is better than the revocation we have (which is why we are
paying `checkRevoked` on every request).

---

## 5. Phased plan (identity phases 4–6)

Continues the numbering from phases 1–3. Each phase is independently shippable
and independently revertible; phases 4 and 5 are additive, only phase 6 deletes.

### Phase 4 — server-side, additive; no mobile release

1. Fix the two documentation errors first, on their own: the flavor-3 docblock in
   `session-verifier.ts` and the `apps/embed` rows in `specs/auth-architecture.md`.
   One-line corrections that should not wait for a migration.
2. Generalize the handoff store's `customToken` field to `credential`.
3. Teach `/api/v1/atproto/callback` and `exchange-code` to issue a `vps_` session
   (via the existing `/system/auth/browser-session`), selected by a request field
   from the device so both credential kinds are servable during the transition.
4. Add the same to `apps/web`'s dev-login response.

**Exit:** an unmodified app still logs in with a custom token; a device that asks
for a session gets one.

### Phase 5 — device transport

1. `src/auth/session-store.ts` over `expo-secure-store`: get/set/clear, plus a
   subscribe for `AuthContext`.
2. `api-client.ts` and `telephony-client.ts` read the token from the store.
   **Delete** the 401 force-refresh retries; a 401 clears the session.
3. `AuthContext` keeps its exported shape (`user`, `initializing`, `linkPhone`,
   `confirmLinkPhone`, `signOut`) with `SessionUser = { uid, phoneNumber? }`,
   backed by the store instead of `onAuthStateChanged`. `signOut` calls
   `POST /auth/otp/revoke` before clearing (keeping the existing
   disable-push-first ordering, which is load-bearing for the same reason).
   `confirmLinkPhone` refetches the profile instead of `currentUser.reload()`.
4. `atproto-login.ts` and `dev-login.ts` request the session credential and write
   it to the store.

**Exit:** the app authenticates end-to-end with no Firebase call anywhere. The
SDK is still installed but dead. Ship a release and let it soak.

### Phase 6 — removal

1. Drop `@react-native-firebase/auth` from `apps/mobile/package.json`. Keep
   `@react-native-firebase/app` and `google-services.json` **only if** the FCM
   path needs them — verify against a prebuild before removing either.
2. Delete `connectDevAuthEmulator`, `AUTH_EMULATOR_URL`, and
   `EXPO_PUBLIC_USE_FIREBASE_EMULATOR`.
3. Flip the ESLint import firewall from "use `@react-native-firebase`, not the JS
   SDK" to "no Firebase client SDK at all."
4. Collapse the wire-file splits where they existed *only* for the RN-transform
   problem, and add the tests those splits were preventing. This is where the
   payoff lands — do not skip it.
5. BFF: delete flavor 3 from `session-verifier`, delete `mintCustomToken` from
   `system-atproto-signin`, and drop the `signBlob` grant if nothing else needs it
   (check `apps/web`'s e2e-login and `user-auth.mintCustomToken` first).
6. Update `specs/auth-architecture.md` (three credentials, two consumers) and add
   a § 12 decision-log entry to `specs/future/mobile-app.md`.

**Exit:** two credential flavors, one issuer, and Firebase Auth reduced to what it
should have been since phase 1 — a user directory.

---

## 6. What was actually done (2026-08-09)

Phases 4–6 shipped as one change rather than three. **apps/mobile has no
release** — it is the Phase-0 scaffold, with no build in anyone's hands — so the
transition period phase 4 existed to create had no one to serve, and a
servable-both-ways `exchange-code` would have been dead configuration from the
moment it merged. The BFF now accepts exactly two credential flavors.

Deviations from the plan above, and the reasons:

- **AsyncStorage, not `expo-secure-store`.** Adding an Expo native module means a
  prebuild and a new dev-client build, which is a different kind of risk from a
  credential swap and deserves to be verified on its own. And it is not a
  regression: `@react-native-firebase/auth` persisted its refresh token in
  Android SharedPreferences — app-private, not Keystore-encrypted — which is
  exactly what AsyncStorage is. **This is parity, and the Keystore upgrade is
  still worth doing** as its own change.
- **The handoff store carries `uid` alongside the credential.** Not in the plan,
  and discovered while writing it: the app keys its onboarding flag table
  (`app_flags`, by uid) and its push registration on the uid *before* any
  authenticated read returns, and `GET /users/me` answers with the PII-stripped
  `ProfileView`. One extra field beats a transient half-session or an extra
  round trip inside the login flow. The uid is an opaque Auth id, useless without
  the credential stored beside it.
- **`phoneNumber` comes from the link response, not a profile refetch.** Same
  cause — `ProfileView` strips it. `POST /auth/otp/link` answers with the number,
  so `confirmLinkPhone` writes it into the local session. This is the trade
  `HttpOtpAuthAdapter` already makes on web, with the same limitation: link on
  device A and device B learns about it on its next link attempt, not before.
- **The wire-file splits were kept, not collapsed.** Phase 6 step 4 proposed
  undoing them. They no longer have to exist — `apiClient` is directly testable
  now (`lib/api-client.test.ts` is the proof) — but a narrow schema module is
  still the right shape, so the file headers were corrected to say the split is
  tidy rather than forced. Collapsing them would be churn in service of a
  paragraph.
- **`@react-native-firebase/app` stayed.** Verified against `app.json`:
  `expo-notifications` needs the FCM sender config from `google-services.json`,
  and the config plugin is what wires it into the Android build. Only `/auth`
  came out.

Fixed in passing: mobile's dev-login had been **broken since identity phase 2**,
which stopped returning the `customToken` it parsed for. It now receives the same
`sessionToken` the real flow ends with.

Not addressed, and pre-existing: `apps/web/e2e/dashboard-protection.spec.ts` and
`master-account.spec.ts` still exchange a custom token for a Firebase ID token
and POST it to `/api/auth/session`, a route phase 2 deleted. They were already
dead; this change does not revive or worsen them.
