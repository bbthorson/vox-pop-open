---
status: draft
last_validated: 2026-08-12
---

# Credential Collapse — one access token, one refresh token, N doors

> **Status:** Sequencing plan, not built. Phase 0 (the loop fix) **shipped
> 2026-08-12**; phases 1–4 are unstarted. **Scope:** retire the opaque `vps_`
> browser token in favour of the session JWT every other gate already uses, so
> that "am I signed in?" has exactly one answer across apps/web, apps/public,
> and apps/mobile. Does **not** change deployment topology — see § 6 for why
> there is no `apps/auth`.
>
> Companion to [`auth-architecture.md`](auth-architecture.md), which describes
> what is true today. Fold each phase into that document as it lands; archive
> this file when phase 4 completes.

---

## 1. Why

Two credentials answer the same question, and they can disagree.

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

## 3. Open decisions

These are cheap to settle here and expensive to settle in a diff.

1. **Responder access-token TTL.** A 15-minute token forces refresh machinery
   into apps/public and apps/mobile, neither of which has any today (`vps_` is
   valid 30 days, so no client thinks about renewal). Proposal: **scope TTL by
   audience** — creators 15 min, responders hours. Same format, same verifier,
   one code path, different `exp`/`aud` at issuance. Keeps apps/public roughly
   as simple as it is now.
2. **apps/public storage** — keep `localStorage`, or move to a cookie? It
   receives its token in a readable JSON response, so `localStorage` is
   available in a way it is not for the redirect-issued web credential.
3. **apps/mobile refresh storage** — SecureStore is the obvious answer; confirm
   it against the phase-4 identity cutover
   (`docs/mobile-identity-cutover.md`), which is recent enough that this should
   not re-litigate it.
4. **Revocation window.** Revoking a refresh family kills the session within one
   access-token lifetime rather than immediately. `auth-architecture.md` already
   accepts that trade for the RSC gate; this extends it to API calls. Worth an
   explicit yes.

## 4. Phases

Each is independently shippable, and the verifier accepts both flavors
throughout 1–3, so no phase logs anyone out.

- **Phase 0 — stop the loop. ✅ 2026-08-12.** `decideSession` in
  `packages/web-api/session-policy.ts`; middleware validates rather than sniffs,
  clears all three cookies on a real redirect response, and shows a refreshed
  JWT to the render that triggered it; login widget refuses to bounce twice.
  Independent of everything below and correct regardless of how § 3 resolves.
- **Phase 1 — one issuer.** Collapse `system-auth-mint.ts` + the browser-session
  endpoint into a single `issueSession(uid, audience)` returning
  `{ accessToken, refreshToken }`. Every door funnels through it. Regroup the
  BFF's auth surface (eight `system-*` route files, three `lib/auth` modules,
  two Firestore adapters) under one named identity module — a rename, not a
  rewrite, and it rides along here rather than being its own project.
- **Phase 2 — issue both.** Every door returns a JWT *alongside* `vps_`.
  `requireAuth` already takes both, so nothing breaks and nothing has to move
  yet.
- **Phase 3 — move clients.** Mobile first (smallest surface, already has secure
  storage), then apps/public, then apps/web's `SessionTokenAuthAdapter`. One PR
  each; each is revertible on its own.
- **Phase 4 — delete.** `vps_`, `otp_sessions`, the second verifier branch, and
  the login widget's `sessionStorage` backstop. Fold the final model into
  `auth-architecture.md` and archive this file.

## 5. What phase 0 does not fix

Recorded so it is not mistaken for done:

- `requireSession` / `requireProfile` still call `cookies().delete()` during an
  RSC render, where Next throws and both swallow it. The deletes are no-ops.
  Harmless now that middleware clears on the way out, but they read as working
  code and should go or move.
- `getAuthenticatedUid()` still falls through Bearer → cookie because the two
  flavors resolve differently. Phase 4 removes the reason for the fall-through.
- The 30-day `otp_sessions` record is still never revoked when a refresh family
  is burned for reuse. Phase 4 removes the record; before then, cross-revoking
  is a small independent hardening.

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
