# Identity roadmap

> **Status:** Scoping draft, authored 2026-05-31. Captures the direction
> decisions taken while finishing the auth finalization (the `useAuth` →
> `AuthPort` migration). Not an implementation plan per feature yet — each
> phase below gets its own scoped PR/spec when it's picked up.
>
> **Companion docs:**
> - [`specs/auth-architecture.md`](../auth-architecture.md) — the live
>   client-side auth architecture (the `AuthPort` + adapters).
> - The `useAuth` → `AuthPort` migration that motivated these decisions is
>   **complete** (the old `auth-finalization-plan.md` workplan was retired
>   once it landed; see git history). Its end state lives in
>   `specs/auth-architecture.md`.
> - [`specs/4c-atproto-prompts.md`](../4c-atproto-prompts.md) — the
>   existing AT-Proto OAuth handshake (for prompt *publishing*), which the
>   login work below reuses.

## Where auth is today

- **Repliers** authenticate by **phone OTP** (it *is* their identity).
- **Creators** authenticate by phone OTP **or** email magic link.
- Identity is a **Firebase UID**; the session is a Firebase `__session`
  cookie. The client auth surface is the typed `AuthPort`
  (`packages/core/ports/auth-port.ts`) with `FirebaseAuthAdapter` /
  `StubAuthAdapter`; the port was deliberately shaped **DID-portable** so a
  future `DidAuthAdapter` is a drop-in (no consumer rewrite).
- AT-Proto OAuth **handshake plumbing already exists** in apps/web
  (`authorize` / `callback` / `client-metadata.json` / `disconnect`,
  `@atproto/oauth-client-node`, DPoP session crypto) — but only as a
  *publishing* capability (an already-logged-in creator connects Bluesky so
  prompts publish to their PDS). It is **not** a login/identity mechanism.

## Decision 1 — Drop email magic link

**Decided (2026-05-31).** Magic-link login is **removed**.

- **Why:** effectively unused, and phone OTP already covers creators (same
  Firebase phone auth, no email-deliverability surface).
- **Impact on the in-flight migration:**
  - `LoginWidget` migrates to the port as **phone-OTP-only** — the
    "Use email instead" toggle, the magic-link verify-on-mount effect, the
    manual-email-confirm path, and the `emailSent` step are deleted.
  - The magic-link **port surface added in #535 is removed** (orphaned):
    the `firebase-email-link` `SignInOptions` / `SignInResult` /
    `ConfirmSignInOptions` variants, `AuthPort.isEmailSignInLink`, the
    `AuthError` `invalid-credential.which: 'email'` value + its catalog
    copy, and the corresponding `FirebaseAuthAdapter` /
    `StubAuthAdapter` impls + tests. (Stripped in a dedicated PR ahead of
    the LoginWidget migration — orphaned surface, no consumer.)
    **`linkPhone` / `confirmLinkPhone` stay** — they're the Settings
    link-phone flow, not email.
  - `AuthService.sendMagicLink` / `signInWithMagicLink` /
    `isSignInWithEmailLink` become dead and can be removed from
    `auth-service.ts` in the same pass.

> Note: email login is **not gone forever as a concept** — see the deferred
> org-identity question, where a shareable email login may re-earn its place.

## Decision 2 (direction) — AT-Proto identity, in two phases

The long-term goal is vox-pop-native AT-Proto identities (e.g.
`@brad.voxpop.audio`). That's **two distinct builds** — important not to
conflate them:

### Phase I — Log in with an *existing* Bluesky DID (near-term, low infra)

The user signs in with their existing `@handle.bsky.social`. Mechanism:

- A **`DidAuthAdapter`** implementing `AuthPort` — the drop-in the port was
  designed for. Lands as a new adapter; consumers don't change (they read
  the port).
- **Reuses the existing OAuth handshake** (`authorize` / `callback` /
  `client-metadata.json`, `@atproto/oauth-client-node`, DPoP) that 4c built
  for publishing.
- **DID → Firebase custom-token bridge:** after OAuth verifies the user
  controls the DID, mint a Firebase **custom token** for a DID-keyed
  account and sign in with it — so all the existing session-cookie + UID
  machinery keeps working untouched. (This is the one consumer that would
  justify the `firebase-custom-token` `signIn` variant deliberately **not**
  added in #535 for lack of a consumer — add it *then*, with the bridge.)
- **No "rip out Firebase":** identity stays a Firebase UID; the DID is bound
  to it. Avoids reworking the canonical user record / session model.

Scopeable now. This is the foundation everything else builds on.

### Phase II — Vox-pop *issues* `@x.voxpop.audio` handles (long-term, infra-heavy)

Being the authority for `*.voxpop.audio` handles is a bigger commitment,
itself with two depths:

- **Handle aliasing only:** publish per-user AT-Proto handle verification
  (DNS `_atproto.<user>.voxpop.audio` TXT, or
  `https://<user>.voxpop.audio/.well-known/atproto-did`) for users who
  already have a DID elsewhere. Gives the branded handle without hosting
  identity.
- **Identity hosting:** vox-pop creates + hosts DIDs (a PDS, or at least
  `did:plc`/`did:web` issuance + somewhere the repo lives). This is
  "vox-pop becomes an identity provider" — the real infrastructure play
  (account migration, key management, availability).

**Key architectural point:** both Phase II depths still land on the same
**`DidAuthAdapter`** seam — the identity is a DID; whether the handle ends
in `.bsky.social` or `.voxpop.audio` is a resolution detail. So **Phase I is
forward-compatible** with Phase II; you don't have to choose the endgame to
start.

## Open question (DEFERRED) — Organization identity

**Not decided — revisit later.** Today orgs are a *grouping*, not an
identity: a creator's membership lives in `orgs: { orgId: role }` custom
claims; the org doesn't authenticate as itself. If/when orgs need their own
identity, the options are:

- **Org as an AT-Proto entity** — its own DID/handle (`@acme.voxpop.audio`);
  clean if orgs should *publish* as themselves. Aligns with Decision 2.
- **Org via email login** — a shareable, non-personal account authenticated
  by **email** (plausibly where the email path dropped in Decision 1
  re-earns its place — orgs are exactly the "not tied to one person's
  phone/Bluesky" case).
- **Status quo** — pure grouping; members authenticate individually, no org
  login.

Deferred pending a product call on whether an org authenticates *as itself*,
and why. No code until then.

## Suggested sequencing

1. **Finish the `useAuth` → port migration, magic-link dropped** —
   `LoginWidget` (phone-only) → `SettingsForm` → public consumers → retire
   `FirebaseAuthProvider`. Gets to the clean, fully-port-based foundation.
2. **`DidAuthAdapter` (Phase I — login with existing Bluesky)** — the first
   real new capability, on the completed port foundation.
3. **Org identity** + **Phase II (`voxpop.audio` handles)** — separate
   design passes when prioritized.

## Lifecycle

Fold the settled parts into [`auth-architecture.md`](../auth-architecture.md)
and delete this draft once Phase I ships (mirrors how `auth-hardening.md`
folded in at B.5).
