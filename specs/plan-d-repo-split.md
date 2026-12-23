---
status: design
last_validated: 2026-07-16
---

# Plan D — Repo split (post-launch, trigger-gated)

> **Update 2026-10-18:** the `vox-pop-core` mirror this plan describes was never
> built (the sync it assumes does not exist). The one public mirror is
> `bbthorson/vox-pop-embed`, for the embed widget only; see
> [`archive/embed-open-source-mirror.md`](archive/embed-open-source-mirror.md).
> Read the `vox-pop-core` passages below as history.
>
> **Update 2026-12-23:** the whole monorepo is public now
> (`bbthorson/vox-pop-open`), so the embed mirror is retired and the split this
> plan describes has no publishing reason left.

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

1. **Core platform repo** = `bbthorson/antiphony`: open-core platform (standalone repo at `api.antiphony.dev`). Legacy in-repo `apps/core-api` and `packages/core` were deleted in Stream 4 E2 (2026-07-14).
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
- **P2 — marketing isolation. DONE 2026-06-18 (additive — does NOT remove
  `(marketing)` from `apps/web`).** Built `apps/marketing` as a standalone
  Next.js static-export app (`output: 'export'`), NOT a separate framework.
  Rationale: zero rewrite, design-system parity, deploys to plain Firebase
  Hosting decoupled from `apps/web`'s App Hosting. **What was built:** copied
  the `(marketing)` pages wholesale (page + growth/help/open/pricing/privacy/
  terms; the no-op group `layout.tsx` was dropped) keeping identical `src/`
  layout so all `@/…` aliases resolve unchanged; **copied** the small shared set
  (`Section`, `Container`, `ui/button`, `ui/card`, `config/app`, `copy/*`,
  `features/landing/{PricingPreview,BetaBadge}`) per the copy-not-package
  decision; a **trimmed `lib/utils.ts`** (just `cn` — dropped the date-fns
  helpers); design parity via the **shared `@vox-pop/design-tokens` preset**
  (consumed, not copied — same `tailwind-preset` + `tokens.css` as apps/web).
  **New auth-free chrome** (`SiteHeader`/`SiteFooter`) replaces apps/web's
  auth-aware `AppLayout`/`AppHeader`: the header CTA links straight into the app
  (`Get started` → `/dashboard`, `Sign in` → `/login`), and the app's edge
  `proxy.ts` fires auth from there (307 to `/login?redirect=` for signed-out
  visitors) — so marketing ships zero firebase/auth deps. A marketing-purity
  ESLint guard (bans `firebase`/`firebase-admin`) is baked into
  `apps/marketing/eslint.config.mjs` too. **Deploy wiring:** `firebase.json`
  `marketing` hosting target (static `apps/marketing/out`, `cleanUrls`, predeploy
  builds design-tokens + marketing, cache headers; no SPA rewrite — it's
  multi-page) + `.firebaserc` maps it to the **existing `vox-pop-simple` site
  (`vox-pop-simple.web.app`)** — marketing takes over that currently-stale site
  (the live app runs on App Hosting, so the default Hosting site is free). The
  vestigial `web` frameworks hosting target in `firebase.json` (an unmapped,
  inert target for that same site) was **removed** so a stray
  `firebase deploy --only hosting` can't rebuild the whole app onto it. Verified: `tsc` clean, lint clean, `next build` exports all 17
  pages (incl. the `help/[slug]` SSG routes) to `out/`. **Gated deploy
  remainder:** a deploy workflow + the `FIREBASE_SERVICE_ACCOUNT_VOX_POP_SIMPLE`
  secret (same posture as deploy-docs); no new site to create since it reuses
  `vox-pop-simple`. **The actual cutover — DONE 2026-06-19.** Triggered by the
  apex→marketing DNS move (Option A in `docs/archive/url-migration.md`): apps/web moved
  to `app.voxpop.phonicfactory.com` (later re-pointed `app.`→`inbox.` by the
  apps/public split — see `specs/apps-public-split.md`), the apex serves
  `apps/marketing`. Removed
  the `(marketing)` route group wholesale (page + growth/help/open/pricing/
  privacy/terms) plus the now-orphaned marketing-only modules (`copy/*`,
  `features/landing/{PricingPreview,BetaBadge}`); root `/` → `/dashboard`
  redirect (`next.config.mjs`), so signed-out visitors land on `/login` via
  middleware. In-app shell cross-links (`AppFooter`, `PublicHeaderActions`
  nav, `DialPad` privacy) repoint to the apex via new `APP_CONFIG.MARKETING_URL`;
  `sitemap.ts` drops the marketing surface (apps/marketing owns it). ESLint
  route-group config + `use-layout-variant` drop the `(marketing)` entries.
  Verified `tsc`/lint/tests clean.
- **P3 — auth ⟂ viewer seam. Step 1 DONE 2026-06-18.** `(public)` fused two
  products: the public viewer (`[handle]/page.tsx` + `opengraph-image.tsx` +
  `not-found.tsx` + `feeds/*/rss` — pure read-only SSR via `server-proxy`, no
  auth/firebase, the most open-sourceable unit) and the auth surface (`login/`,
  `complete-atproto-login/` [the ATProto-OAuth / DID-first-signup callback],
  `dev-login/`). **The two halves shared nothing internal** — the only common
  file was `(public)/layout.tsx`, a no-op pass-through (`<>{children}</>`); auth
  pages get chrome from their own `AuthPageLayout`. **Step 1 executed** as a
  clean, **URL-preserving** move (route-group parens are stripped, so
  `(auth)/login` still serves `/login` — `proxy.ts`'s hardcoded `/login`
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
  `app/api/v1/atproto/*`, and the `proxy.ts` session logic — bundled when a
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
