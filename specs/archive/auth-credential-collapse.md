---
status: complete
last_validated: 2026-08-12
---

# Credential Collapse — one access token, one refresh token, N doors

> **Status: COMPLETE.** Phases 0–4 all shipped **2026-08-12**. The opaque `vps_`
> token does not exist — no client mints it, no client reads it, nothing issues
> it, and the verifier rejects it. **"Am I signed in?" has exactly one answer**
> across apps/web, apps/public and apps/mobile, and one credential to give it.
>
> This file is now a **record of the argument**, not a plan. What is *true* lives
> in [`auth-architecture.md`](auth-architecture.md); read that first. Kept
> unarchived only until the two open questions below are settled or moved.
>
> **Scope, as executed:** phases 1–2 were server-side and additive — every door
> issued a JWT pair *alongside* `vps_`. Phase 3 spent that seam one client at a
> time (apps/public → apps/web → apps/mobile). Phase 4 deleted the credential and
> everything that existed to serve it. Deployment topology is unchanged; see § 6
> for why there is no `apps/auth`.
>
> **Still open, and deliberately not answered by this work** (§ 3): whether a
> signed-in apps/web creator should be able to reply on apps/public, and whether
> apps/web creators should verify a phone by OTP at all. Neither blocked any
> phase. Both are now easier to answer than they were, because
> `VerifiedSession.audience` is total — a route can gate on tier without a null
> case, which is exactly what those questions are about.

---

## 1. Why

Two credentials answer the same question, and they can disagree.

*(This section describes the state that motivated the work, in the present tense
it was written in. None of it is true now.)*

| Surface | Consults | Server-side lifetime |
| :-- | :-- | :-- |
| RSC gate, `serverProxy` | `__session` session JWT | 15 min |
| apps/web browser, apps/public, apps/mobile | opaque `vps_` bearer | **30 days** |

A disagreement between the login page and the dashboard is not a wrong answer,
it is an infinite redirect loop — both bounce unconditionally, and nothing
counts iterations. That shipped, and only ended when the user cleared cookies by
hand. Phase 0 closed the known paths; only collapsing the credentials makes the
divergence *unrepresentable*.

There is a second, quieter reason. The JWT was chosen for the RSC gate because
that path "cannot afford a lookup". But the browser presents `vps_`, so
`resolveOtpSession` does a **Firestore read on every authenticated API call** —
exactly the cost the JWT exists to avoid, relocated from RSC to the BFF.

### What `vps_` is not

It lives in a collection called `otp_sessions`, which invites the assumption
that it is the responder phone-login credential. It is not. It is the bearer for
*every browser and native client*, obtained three ways: the AT Proto callback
(`completeServerLogin`), phone OTP verification, and mobile's handoff-code
redemption. Phone OTP is a **door**, not a credential type. Sizing this
migration as "clean up something in apps/public" is the mistake to avoid.

## 2. Target model

Two token *roles*, one format, N doors.

| | Credential | Presented to | TTL | Verified by |
| :-- | :-- | :-- | :-- | :-- |
| **Access** | session JWT (Ed25519) | RSC gate, BFF `requireAuth` — the only thing any client ever sends | audience-scoped (§ 3) | offline, in-process |
| **Refresh** | opaque `vpr_`, rotating | one endpoint, nothing else | 5d sliding, revocable | Firestore record |

Doors (AT Proto OAuth, phone OTP, mobile handoff) stop being credential types
and become ways to reach one issuer. `sessionVerifier` drops to a single flavor,
and the shape-routing between flavors goes with it.

### How the browser carries a bearer

`__session` is HttpOnly and host-only on `inbox.voxpop.audio`, so JS cannot read
it and the browser will not send it to `api.voxpop.audio`. That constraint is
the entire reason a third credential exists. Two ways out:

- **Bearer JWT** — the access token becomes JS-readable. Same posture as
  `vp_browser_token` today, except **15 minutes instead of 30 days**, so it is
  strictly a hardening. Works identically for web, public, and mobile.
- **Shared-domain cookie** — `Domain=voxpop.audio` plus `credentials: 'include'`.
  JS never touches a token, so XSS cannot exfiltrate it. But it needs real CSRF
  defence on the BFF (`SameSite=lax` does not separate two subdomains of one
  site), and does nothing for mobile, which is native and cookie-less.

**Decision: bearer JWT.** One mechanism across three clients is the
maintainability win being bought. The shared-domain cookie can be layered onto
apps/web later as defence-in-depth without disturbing the model.

## 3. Decisions — settled 2026-08-12

All four resolved before phase 1. Recorded with what they cost, because the
reasoning is what a later reader needs.

1. **Responder access-token TTL: audience-scoped.** Creators 15 min, responders
   **12 hours and no refresh token at all**. Same format, same verifier, one code
   path, different `exp`/`aud` at issuance. The whole policy lives in
   `SESSION_POLICY` (`packages/shared/auth-tokens.ts`); no call site re-derives
   it.

   **A wrinkle, and then a correction.** "Responders get hours" was proposed
   against `vps_`'s 30 days, and `otp-sessions.ts` is explicit that those 30 days
   exist so a responder returning days later is not sent through another Twilio
   round trip — the most abandonment-prone step in the reply flow. Reading that
   as a live requirement, the first implementation gave responders a 30-day
   *refresh family*: the requirement moved from the access tier to the refresh
   tier, where it would be stored and revocable.

   That was over-built, and the requirement was overstated. **Repeat replying is
   rare** — a listener does not answer prompts all day — so the session that has
   to survive is a *sitting*, not a month. Twelve hours covers a sitting with
   room to spare, and an occasional re-verify is the honest price of not keeping
   a month-long credential alive for a use that does not happen.

   So responders get one short-lived token and nothing else. Nothing to rotate,
   nothing to store, nothing to revoke, and **no renewal path in apps/public** —
   which is what § 3.1 wanted in the first place. `SESSION_POLICY` expresses this
   as `refreshTtlSeconds: null`, and the refresh store *throws* if asked to
   create a family for such a tier, so the rule is enforced rather than merely
   observed.

2. **apps/public storage: keep `localStorage`.** It receives its token in a
   readable JSON response, so `localStorage` is genuinely available in a way it
   is not for the redirect-issued web credential. And the JWT's 12 hours is
   already a hardening over the 30-day `vps_` sitting in that same
   `localStorage` today, so the move is a net improvement without touching
   storage at all. A cookie remains available later as defence-in-depth.

3. **apps/mobile refresh storage: AsyncStorage for now, SecureStore as its own
   change.** `docs/mobile-identity-cutover.md` § "AsyncStorage, not
   expo-secure-store" already litigated this: SecureStore means a new native
   module, a prebuild, and a dev-client rebuild, and AsyncStorage is *parity*
   with what `@react-native-firebase/auth` did (Android SharedPreferences, no
   Keystore). Holding a refresh token rather than a bearer does not change that
   calculus enough to bundle a native-build change into a credential migration.
   Phase 3 should land the switch; SecureStore lands separately, where the
   native build can be verified in isolation.

4. **Revocation window: accepted, for both tiers.** Revoking a refresh family
   kills the session within one access-token lifetime rather than immediately.
   `auth-architecture.md` already accepts that for the RSC gate; this extends it
   to API calls.

   **What it actually costs, stated plainly:** today a `vps_` revoke is
   immediate — delete the record, the next call 401s. After phase 3 a revoked
   creator keeps working for up to 15 minutes and a revoked **responder for up
   to 12 hours**. That is the real regression in this design, and it is accepted
   because the alternative is a Firestore read on every authenticated request,
   which is the cost the JWT exists to avoid. If a specific route ever cannot
   live with it, the answer is a revocation check on that route, not a shorter
   TTL everywhere.

5. **Backward compatibility: none.** With a single user on the system,
   invalidating sessions is cheaper than carrying compatibility shims, so the
   phase-1/2 scaffolding was deleted rather than deprecated —
   `POST /system/auth/browser-session`, the `sessionJwt`/`accessToken` dual
   naming, `completeServerLogin`'s fallback, the optional JWT fields on
   `HandoffEntry`, and the defaulted audience on refresh records. Anything that
   would have needed a migration instead fails closed and sends the holder back
   through login. Revisit before there is a second user.

## 4. Phases

Each is independently shippable, and the verifier accepts both flavors
throughout 1–3, so no phase logs anyone out.

- **Phase 0 — stop the loop. ✅ 2026-08-12.** `decideSession` in
  `packages/bff-client/session-policy.ts`; middleware validates rather than sniffs,
  clears all three cookies on a real redirect response, and shows a refreshed
  JWT to the render that triggered it; login widget refuses to bounce twice.
  Independent of everything below and correct regardless of how § 3 resolves.
- **Phase 1 — one issuer. ✅ 2026-08-12.** `issueSession(uid, audience)` and its
  sibling `renewSession` live in `apps/vox-pop-api/src/lib/identity/`. Every
  route under `/system/auth/*` delegates to them and mints nothing itself;
  `/session` gained `audience` and `includeBrowserToken`, and
  `POST /browser-session` is **deleted**. The refresh record stores its family's
  audience, so a rotation cannot be talked into a higher tier than the login
  granted.

  **Three roles, not one service.** `lib/identity/ports.ts` names them —
  *generate* (`AccessTokenIssuer`), *check* (`AccessTokenVerifier`), *store*
  (`RefreshTokenStore`) — and `adapters.ts` is the one file that says which
  implementation each is bound to. One process does all three today and Firebase
  backs the storage, which is right for now; the point is that "could storage be
  something else?" is now a one-file question instead of an archaeology
  exercise. Storage is the seam most likely to move: nothing about a rotating
  opaque token wants a document database, and a self-hosting carrier deployment
  may have no Firebase at all.

  This does **not** reopen § 6. That section rejects a separate auth
  *deployable*, and its reasoning is untouched — this is internal segmentation,
  which is what makes the deployment question answerable later.

  **The ports paid for themselves during the refactor, not after it.** Writing
  `RefreshTokenStore.create(uid, audience, familyId?)` as an explicit interface
  is what exposed that the existing function was `(uid, familyId?, audience?)`
  — audience optional and last, because it had been appended to a signature that
  predated it. Binding the two together in `adapters.ts` therefore passed the
  audience straight into `familyId`, and **every login would have silently
  joined a family literally named `"creator"`**. Nothing would have thrown; the
  families would just have been wrong, and reuse detection — which is entirely
  family-scoped — would have been quietly meaningless, with one global family
  per tier. Tests caught it, but the reason it was *catchable* is that declaring
  the port forced the argument order to be stated twice and reconciled.

  The generalisable part: an interface extracted over existing code is a
  differential audit of that code, and the seams worth extracting first are the
  ones where a parameter has accreted over time. The fix was to make the
  signature match the port — audience required and second — so the mistake is a
  type error rather than a data bug (`refresh-tokens.ts`).

  *Deviation from the plan:* the file-move half — "regroup … under one named
  identity module" — was done only for `lib/auth` → the new `lib/identity`
  seam. The two Firestore token adapters **stayed** in
  `adapters/outbound/firebase/`, because moving them would break the hexagonal
  layout CLAUDE.md documents (outbound adapters live under `adapters/outbound`,
  not in `lib/`). They are reached through the ports instead, which gets the
  decoupling without the directory violation.

- **Phase 2 — issue both. ✅ 2026-08-12.** Every door returns a JWT pair
  alongside `vps_`:
  - **AT Proto (web)** — already did; `completeServerLogin` now gets all three
    credentials in one system call instead of two.
  - **Phone OTP** — `/auth/otp/verify` returns `accessToken` on the **responder**
    audience (no refresh token — see § 3.1), next to the unchanged
    `sessionToken`.
  - **Mobile handoff** — the pair is parked in the handoff store beside the
    opaque credential and handed back by `/atproto/exchange-code`.

  Additive for *clients* — every surface still reads the credential it always
  read — but **not** backward-compatible on the wire. Per § 3.5 the deploy-order
  shims were removed rather than kept: there is one name for the access token,
  no fallback, and a response missing a credential fails the login instead of
  half-completing it.

- **Phase 3 — move clients.** One PR each; each is revertible on its own.

  **Order: apps/public, then apps/web, then apps/mobile.** This is *inverted*
  from what this plan originally guessed ("mobile first, smallest surface"), and
  the inversion is the main thing phases 1–2 taught. The sizes were misjudged
  because they were estimated by surface area — lines of client code — when the
  thing that actually varies is **whether the client has to renew**:

  - **apps/public — smallest. ✅ 2026-08-12.** The responder tier has no refresh
    token at all (§ 3.1), so there was nothing to renew.
    `HttpOtpAuthAdapter` (`packages/web-auth/lib/auth/http-otp-adapter.ts`) now
    holds `accessToken` and ignores the `sessionToken` the BFF still returns.

    It was *not* quite the pure swap predicted, and the difference is worth
    recording because it is a general property of this migration rather than a
    quirk of this client. `vps_` lasted 30 days and the client had no idea when
    it died; the JWT lasts 12 hours and arrives with `accessExpiresAt`. **A
    client that can see an expiry is obliged to act on it** — so the adapter
    grew an expiry check at both boundaries (boot *and* `getToken`, because a
    prompt page is a tab left open and 12 hours can elapse mid-visit), a 30s
    skew so a token cannot expire in flight, and an explicit `Date.parse` NaN
    guard, since NaN compares false against everything and would otherwise read
    as "not expired". Expiry ends the session rather than withholding the token,
    so the gate re-renders and the user re-verifies *before* recording instead
    of discovering it at upload.

    Two things fell out of the work:
    - Storage went from two keys (`voxpop_http_session_token` / `_user`) to one
      versioned envelope, `voxpop_responder_session_v2`. Adding expiry as a
      third independent key would have made desync possible in exactly the
      worst direction — a token with no expiry is the stale-but-looks-live
      state being removed. Old keys are swept on boot; nothing migrates.
    - **`VerifyOtpResponseSchema` in `@vox-pop/shared` never got the phase-2
      fields.** The BFF added `accessToken`/`accessExpiresAt` to its own
      OpenAPI route schema, so both sides typechecked against *different*
      schemas and the shared codec quietly stopped describing the wire. Phase 3
      surfaced it only because a client finally tried to read the fields. When
      an endpoint gains a field, the shared codec is the change — the route
      schema is not a substitute for it.
  - **apps/web — middling. ✅ 2026-08-12.** `vp_browser_token` now carries the
    same creator JWT as `__session`, and `SessionTokenAuthAdapter` presents it.

    The prediction here was half right and the wrong half was the expensive one.
    Middleware *is* the renewal seam — but **middleware only runs on document
    navigations**. That was invisible while the browser's credential lasted 30
    days and outlived any tab; with a 15-minute token, a creator who opens the
    dashboard and reads replies without navigating has every API call 401 after
    fifteen minutes, against a session whose refresh token is perfectly good and
    which middleware will never be asked to spend. So phase 3b had to build the
    renewal path it assumed it would inherit:
    `POST /api/v1/auth/session/refresh`, same-origin, spending the HttpOnly
    refresh cookie and returning only an expiry.

    **That route must be single-flighted by its caller, and this is the load-
    bearing detail.** Parallel hooks each asking for a token would each redeem
    the same refresh token; rotation with reuse detection reads concurrent
    redemptions as theft and revokes the whole family — so the naive version
    does not waste calls, it signs the user out when the app is busiest. The
    adapter shares one in-flight promise; the BFF's 30-second grace window is
    the backstop for what still races. **This is a smaller rehearsal of the
    mobile mutex**, and doing it here first was worth more than the ordering
    saved: the pattern is now written down and tested on the easier surface.

    Two inversions fell out, both silent if missed:
    - `attachRefreshedCookies` must **rewrite** the readable cookie with the new
      access token, never carry the old value forward. Carrying forward was
      correct for an opaque token (the value never went stale, only the cookie's
      expiry did) and is wrong for a signed one — it would stamp a fresh 5-day
      `maxAge` onto a JWT expiring in seconds, recreating the half-signed-in
      state *invisibly*, since the cookie is present and merely useless.
    - `mintBrowserSession` is gone from the policy, middleware, and the BFF's
      refresh route. It asked for a replacement `vps_`; there is no second
      credential to mint, so ordinary renewal is the whole recovery path.

    Still outstanding: `completeServerLogin` keeps an `includeBrowserToken`
    option with exactly one caller — dev-login, on **apps/mobile's** behalf.
    Mobile reads that token from the JSON body and has no renewal, so handing it
    a 15-minute JWT would break dev sign-in in a way that looks like a mobile
    bug. Phase 3c deletes the option with the credential.
  - **apps/mobile — largest, and the real work of phase 3. ✅ 2026-08-12.**
    `docs/mobile-identity-cutover.md` § 2 flagged why: there is **no middleware
    equivalent**. `session-store.ts` now holds the JWT pair and single-flights
    its own renewal; sign-out revokes the refresh family through the BFF.

    The mutex was the predicted hard part and it was: an outbox flush, a sync
    pull, a refetch and a push-token sync can all ask for a bearer at once on
    resume, and if each spent the refresh token the BFF would see concurrent
    redemptions — which reuse detection reads as **theft** and answers by
    revoking the family. The naive version does not waste calls, it silently
    signs the user out at the busiest moment. Having built the same pattern on
    apps/web first (phase 3b) made this the smaller half of the work.

    **The larger half was the objection nobody had costed.** § 2's sharpest
    point was that a 5-day refresh family means "a phone unused over a long
    weekend comes back to a dead session", and against a flat creator policy
    that is simply true — re-signing in on mobile is the whole web-brokered AT
    Protocol ceremony through an in-app browser, the heaviest interaction in the
    product. Shipping that as a side effect of a mechanism change would have
    been a regression nobody would have approved on its own.

    So idle lifetime became a property of the **client**, not the tier:
    `client: 'native'` buys a 30-day refresh family (`SessionClient`,
    `refreshTtlSecondsFor`), stored on the family record so rotations preserve
    it. Deliberately *not* a third audience — apps/mobile is a `creator` and
    must be, since it is the creator app; `aud` carries privilege, and putting a
    device distinction there would have been the first crack in that.

    Net posture, which is the comparison that matters: the credential presented
    on every request drops from a **30-day** opaque bearer to a **15-minute**
    JWT, and the 30 days moves to a rotating, revocable token that authenticates
    nothing and detects replay. `docs/mobile-identity-cutover.md` § 2 is
    annotated rather than rewritten — its objections were right, and each one
    shaped the answer.

    Also folded in, since mobile was the last holder: `HandoffEntry.credential`,
    `sessionToken` on `/atproto/exchange-code`, and `includeBrowserToken` on
    `completeServerLogin` are all **gone** — items phase 4 had been holding.

  **Open design question, raised 2026-08-12 and not yet answered:** should a
  signed-in apps/web creator be able to reply to prompts on apps/public? The BFF
  side already allows it — it accepts both audiences, so a creator token
  authenticates there fine — but the *credential* does not travel: `__session` is
  host-only on the dashboard origin and apps/public reads `localStorage` on
  another. That is the same cross-origin constraint § 2 describes, and it makes
  this a real design question rather than a config flag. Related and separate:
  whether apps/web creators should have to verify a phone number by OTP at all.
  Both should be settled before phase 3 moves apps/public, since they decide
  whether "responder" stays a tier a creator can also hold.
- **Phase 4 — delete. SHIPPED 2026-08-12**, in two commits (BFF, then apps/web).
  Purely server-side and client-side cleanup: no client read `vps_` by this
  point, so nothing here was coordinated and none of it could log anyone out of
  an app that had already moved.

  Deleted: `otp-sessions.ts` and the `otp_sessions` collection; `POST
  /auth/otp/revoke`; `includeBrowserToken` on `/system/auth/session` and on
  `issueSession`; `sessionToken` on `/auth/otp/verify`; `sessionVerifier`'s
  second branch and the shape-routing in front of it; `getAuthenticatedUid()`'s
  Bearer → cookie fall-through; the login widget's `sessionStorage` backstop;
  and `vp_browser_token`, collapsed into a now-readable `__session`.

  `VerifiedSession.audience` became **total**, which is the one item on that list
  that is a capability rather than a subtraction. While the null existed, every
  tier gate had to decide what "no tier" meant and the only safe answer was to
  reject — so no tier gate could be added to a route apps/public reached, since
  one token served both. That is what unblocks the two open questions above.

  Three things phase 4 turned out to be, that the plan did not anticipate:

  - **Two workarounds became hazards, not merely dead weight.** The login
    widget's loop-breaker and the Bearer → cookie fall-through both existed
    because two credentials could disagree. Left in place, the first can only
    fire spuriously (signing out a user who was fine) and the second lets a
    request presenting a *bad* credential be authenticated by ambient cookie
    authority. Deleting the credential without deleting its workarounds would
    have been the worse half of the job.
  - **Dropping `HttpOnly` from `__session` is a hardening.** It reads as the
    opposite. The value browser JS could already read was good for 30 days
    against every authenticated route; it is now good for 15 minutes, and the
    refresh token that mints more stays HttpOnly.
  - **One cookie cannot desynchronise from itself.** Three cookies for two
    credentials produced a half-signed-in bug in each direction — first the
    readable copy silently expiring under a sliding `__session`, then, once it
    held the JWT, the risk of carrying a stale value forward with a fresh 5-day
    `maxAge`. Equal values drift; the same value does not.

  Already done ahead of schedule, in phase 3, because it removed their last
  reader: `POST /system/auth/browser-session`, `credential` on `HandoffEntry`,
  `sessionToken` on `/atproto/exchange-code`, `mintBrowserSession` on the refresh
  routes, and `completeServerLogin`'s `includeBrowserToken`.

  **One operational step remains and is not code:** the `otp_sessions`
  collection still holds documents in the deployed Firestore. Nothing reads or
  writes it and the records are digests rather than tokens, so it is inert — but
  it has **no TTL policy** (checked: `firestore.indexes.json` carries `ttl: true`
  for `idempotency_keys`, `rate_limits` and `web_refresh_tokens`, and not for
  this one), so it will not clear itself. The deleted module's docblock claimed
  otherwise. Tracked in `docs/tech-debt.md` § Orphaned `otp_sessions`
  collection.

## 5. What phase 0 does not fix

Recorded so it is not mistaken for done:

- ~~`requireSession` / `requireProfile` still call `cookies().delete()` during an
  RSC render, where Next throws and both swallow it.~~ **Fixed in phase 4.** The
  deletes were no-ops that read as working code — the worst kind of cleanup —
  and are gone; middleware is the only place in a Next request that can actually
  clear a cookie.
- ~~`getAuthenticatedUid()` still falls through Bearer → cookie.~~ **Fixed in
  phase 4**, along with the verifier branch that was its reason.
- ~~The 30-day `otp_sessions` record is never revoked when a refresh family is
  burned for reuse.~~ **Moot:** phase 4 deleted the record type. The point
  generalises and is worth keeping: revocation must reach *every* credential a
  login produced, or "sign out" is a partial statement. Today one login produces
  one family, and killing it is complete.

## 6. Why there is no `apps/auth`

Considered and rejected — for the third time, so here is the reasoning in
writing.

**The BFF already is the auth service:** issuance (`system-auth-mint.ts`),
signing key and JWKS, verification (`session-verifier.ts`), AT Proto OAuth state
(`system-atproto-state.ts`), DPoP session ciphertext
(`system-atproto-session.ts`), DID→uid signin (`system-atproto-signin.ts`),
mobile handoff codes (`system-atproto-handoff.ts`), phone OTP (`auth-otp.ts`).

A new deployable would collect **nothing**, because everything portable is
already there and everything left in apps/web is left there for reasons a
backend service does not change: `Set-Cookie` is per-origin, middleware is the
only place in a Next request that can read the incoming cookie and write the
outgoing one, and the `@atproto/oauth-client-node` agent is origin-bound (its
persistence is *already* delegated to the BFF via those `system-atproto-*`
stores).

And the BFF must keep the verifier regardless, since it verifies every request.
So auth cannot be moved out — only duplicated, leaving issuer and verifier in
separate services sharing a signing key, with a network hop added to the login
path. Strictly worse.

**Triggers that would change this answer:**

- More than one BFF sharing one identity — e.g. carrier deployments. But
  [`future/telecom-identity.md`](future/telecom-identity.md) § 5 argues each
  carrier is its *own* identity authority, which points away.
- Compliance requiring the signing key in an isolated blast radius.
- Independent scaling. It will not: a refresh is one Firestore read per user per
  15 minutes.

**Not the same question:** the `auth.voxpop.audio` in
[`plan-d-repo-split.md`](plan-d-repo-split.md) § P3 is a **frontend origin** for
the login UI (it pulls `app/api/auth/*` out of apps/web). That may still be
worth doing for cookie-scope reasons, and it is orthogonal to everything here.
