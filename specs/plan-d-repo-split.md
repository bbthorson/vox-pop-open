# Plan D — Repo split (post-launch, trigger-gated)

> **Status:** parked — gated on Plan A and on a real trigger · **Scope:** private
> `vox-pop` monorepo + the package-publishing setup.
>
> This plan exists so the split is a *known, sequenced move* rather than a
> scramble when the first trigger fires. **Do not execute speculatively.**

## Goal / done-bar

Be able to split a connector into its own repo **cheaply and safely** when it
earns one — without destabilizing the shared API contract.

**Done (per split):** the connector lives in its own repo, depends on a
**published, versioned** `@vox-pop/shared`, and has independent CI/deploy — with
no version-skew chaos for the rest.

## The current shape (why not now)

- Monorepo: plain **npm workspaces** (`apps/*`, `packages/*`), no Turbo/Nx.
  Dependency direction already flows inward (`apps → packages`), enforced by Plan
  A's A6 lint.
- `vox-pop-core` (this mirror) **already presents "core as root" externally** via
  the one-way sync — so the polyrepo "core is independently consumable" benefit is
  already realized without a split.
- The blocker is `@vox-pop/shared`: in the monorepo, contract changes are
  **atomic** (one PR, type-checker catches every consumer). Split repos turn
  `shared` into a **published, versioned** dependency — every consumer pins a
  version and a schema change becomes an N-repo coordinated release. Pre-launch,
  with the contract still moving, that's the wrong trade.

## Gate (both must hold)

1. **Contract stable** — Plan A done; the public surface + `@vox-pop/shared` are
   no longer churning, so versioning `shared` is tolerable. *This is the hard gate.*
2. **A real trigger** — a specific connector hits one of:
   - independent deploy cadence not achievable via monorepo CI path-filtering;
   - a distinct **security boundary** (e.g. `apps/ivr` and telephony secrets);
   - **external contributors** scoped to just that connector.

No trigger → no split. The monorepo wins on velocity until one fires.

## The seam (order of operations when triggered)

1. **Core platform repo** = what `vox-pop-core` already is: `apps/core-api`,
   `packages/core`, `packages/shared`, `lexicons`. This becomes the canonical
   root, not a mirror-of-a-monorepo.
2. **First connector to split = `apps/ivr`** (private; telephony security
   boundary makes it the natural first mover — see Plan B). Cheap, low-risk,
   token-consuming rather than dangerous.
3. **Then the web-product decomposition.** `apps/web` is the target of a planned
   split into **four web products** — marketing, public prompt viewer, dashboard,
   embed (see [`architecture.md`](architecture.md) § "Four web products"). Order:
   **marketing site first** (cheapest, cleanest boundary — coopt the existing
   static site + DNS), then the entangled **public viewer / dashboard** split
   (shared auth + components), plus the **auth origin** graduating from
   route/subdomain to its own deployable. The **public viewer is the most
   open-sourceable unit** (a reference AT Protocol projection client) — a strong
   open-core first mover *alongside* IVR, not strictly after it.
4. **The composition/BFF layer stays in the product monorepo longest** — whatever
   remains most tightly coupled after the viewer/dashboard split has the least to
   gain from isolation.

## Pre-staging (ungated — in-monorepo, do *before* any trigger)

The discipline is **decompose inside the monorepo first, then split**, so a split
is a mechanical lift-out rather than a refactor. These steps are reversible, ship
no repo changes, and are safe pre-launch. They do **not** trip the gate.

- **P1 — route-group boundary lint (DONE 2026-06-18).** `apps/web`'s four web
  products already live as Next route groups (`(marketing)`, `(public)`,
  `(dashboard)`, `(focus)`). Added `no-restricted-imports` blocks in
  `apps/web/eslint.config.mjs` (mirroring Plan A's A6 ban) so no group may import
  another group's internals, plus a **marketing-purity** rule: `(marketing)` may
  not import `@/lib/api/*`, `@/lib/auth/*`, `@/contexts/*`, or firebase — locking
  in its statically-deployable nature. No cross-group imports existed at the time;
  the rule is a forward guard. Proven to fire (cross-group + auth import both
  error) then revert clean.
- **P2 — marketing isolation (next). Target decided 2026-06-18: a standalone
  Next.js static-export app (`apps/marketing`, `output: 'export'`), NOT a
  separate framework.** Rationale: zero rewrite, keeps design-system parity with
  the app, and a static export deploys to plain Firebase Hosting — fully
  decoupled from `apps/web`'s App Hosting deploy. Deploy model **mirrors the
  `embed` hosting target** (static `out/` dir + predeploy build + cache headers);
  it takes over the currently-stale `vox-pop-simple.web.app` (the `web` hosting
  target — the live app runs on App Hosting, so that site is free). `(marketing)`
  is already nearly self-contained (only shared UI primitives + its own
  `content/*` + `features/landing/*`). Open sub-decision at execution time: the
  handful of shared primitives (`Section`, `Container`, `ui/button`,
  `@/config/app`) — **copy into `apps/marketing`** (cheapest; minor divergence is
  fine for a static site) vs. extract a shared UI package (only worth it if other
  products will consume it). `content/*` + `features/landing/*` move wholesale.
- **P3 — auth ⟂ viewer seam. Step 1 DONE 2026-06-18.** `(public)` fused two
  products: the public viewer (`[handle]/page.tsx` + `opengraph-image.tsx` +
  `not-found.tsx` + `feeds/*/rss` — pure read-only SSR via `server-proxy`, no
  auth/firebase, the most open-sourceable unit) and the auth surface (`login/`,
  `complete-atproto-login/` [the ATProto-OAuth / DID-first-signup callback],
  `dev-login/`). **The two halves shared nothing internal** — the only common
  file was `(public)/layout.tsx`, a no-op pass-through (`<>{children}</>`); auth
  pages get chrome from their own `AuthPageLayout`. **Step 1 executed** as a
  clean, **URL-preserving** move (route-group parens are stripped, so
  `(auth)/login` still serves `/login` — `middleware.ts`'s hardcoded `/login`
  redirect and all links keep working): created an `(auth)` group with a no-op
  pass-through `layout.tsx`, `git mv`'d the three auth page-dirs in, left the
  viewer as `(public)`. `login/` + `dev-login/` keep their own
  `AuthenticatedProviders` sub-layouts. Added the fifth `(auth)` boundary-lint
  block (and wired `(auth)` into the other four groups' cross-group bans) plus a
  **viewer-purity lint** (`(public)` may not import `firebase`, `firebase/*`,
  `@/lib/auth/*`, `@/lib/firebase/*`), mirroring the marketing rule, to lock the
  viewer as auth-free SSR. Verified: lint green (0 errors), typecheck clean,
  both new rules proven to fire then reverted. **Step 2 (deployable, gated):**
  the eventual `auth.voxpop…` origin also pulls `app/api/auth/*`,
  `app/api/v1/atproto/*`, and the `middleware.ts` session logic — bundled when a
  trigger fires.
- **Note:** IVR's in-monorepo decomposition is effectively already done —
  `apps/telephony` is a clean standalone connector. Its only remaining step is the
  actual repo split, which stays gated.

## Work items (per split, when triggered)

### D1 — Publish the contract package
- Publish `@vox-pop/shared` (and `@vox-pop/core` if a connector needs it) to a
  registry (GitHub Packages or private npm). Adopt **semver** discipline.
- **Decision:** registry choice; whether to adopt **changesets** for release
  automation (recommended once >1 external consumer).
- **Accept:** a connector repo can `npm install @vox-pop/shared@x.y.z`.

### D2 — Stand up the connector repo
- New repo for the connector; depends on the pinned `@vox-pop/shared`. Its own
  CI/deploy. Move the connector's `apps/<name>` tree out of the monorepo.
- **Accept:** connector builds/tests/deploys from its own repo against the
  published contract.

### D3 — Rework the sync story
- Today the sync curates a subset of the private monorepo into `vox-pop-core`.
  Once core is its own published-package root, reconsider whether the mirror is
  still a *copy* or becomes the *source* for `@vox-pop/shared`.
- **Accept:** one clear, documented flow for where the contract package is
  published from.

## Anti-goals / cautions

- **Don't** split `@vox-pop/shared` or any contract package out from under a
  moving contract (that's the whole gate).
- **Don't** re-split `apps/embed` — it's fine as a mirrored app.
- **Don't** build a connector SDK / generic framework to "prepare" for the split.
- Expect costs: version skew, coordinated releases, CI fan-out. Mitigate by
  keeping post-launch `shared` changes rare and semver-clean.

## Sequencing

Parked behind Plan A + a trigger. **Revisit post-launch**, IVR first, only once
B3 has made `apps/ivr` a clean standalone app inside the monorepo (so the split
is a lift-out, not a refactor). The web-product cohort (marketing → public
viewer / dashboard → auth origin) follows the same lift-out discipline: decompose
`apps/web` into clean standalone apps *inside* the monorepo first, then split.
